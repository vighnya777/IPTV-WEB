#!/usr/bin/env node
/**
 * Zero-dependency Node.js 18+ Vega Provider Runner for IPTVMine Pro Web.
 * Executes Vega JS scraper modules (catalog, posts, meta, episodes, stream)
 * cleanly server-side without requiring a browser WebView.
 */
import crypto from "node:crypto";

const _stdin = process.stdin;
const _stdoutWrite = process.stdout.write.bind(process.stdout);
const _procExit = process.exit.bind(process);
const _safeProcess = Object.freeze({
  env: Object.freeze({}),
  version: process.version,
  platform: process.platform,
  arch: process.arch,
});

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function repairMojibake(str) {
  if (!str || !/[\u00c2\u00c3\u00e2]/.test(str)) return str;
  return str
    .replace(/\u00e2\u20ac\u201c/g, "\u2013")
    .replace(/\u00e2\u20ac\u201d/g, "\u2014")
    .replace(/\u00e2\u20ac\u02dc/g, "\u2018")
    .replace(/\u00e2\u20ac\u2122/g, "\u2019")
    .replace(/\u00e2\u20ac\u0153/g, "\u201c")
    .replace(/\u00e2\u20ac\u009d/g, "\u201d")
    .replace(/\u00e2\u20ac\u00a6/g, "\u2026")
    .replace(/\u00e2\u0080\u0093/g, "\u2013")
    .replace(/\u00e2\u0080\u0094/g, "\u2014")
    .replace(/\u00e2\u0080\u0099/g, "\u2019")
    .replace(/\u00c2\u00a0/g, " ")
    .replace(/\u00c2 /g, " ");
}

function decodeEntities(str) {
  if (!str) return "";
  const decoded = String(str)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&ndash;/g, "\u2013")
    .replace(/&mdash;/g, "\u2014")
    .replace(/&rsquo;/g, "\u2019")
    .replace(/&lsquo;/g, "\u2018")
    .replace(/&rdquo;/g, "\u201d")
    .replace(/&ldquo;/g, "\u201c")
    .replace(/&hellip;/g, "\u2026")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  return repairMojibake(decoded);
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function parseHtml(html) {
  const root = { type: "root", tag: "#root", attribs: {}, children: [], parent: null };
  const stack = [root];
  const str = String(html || "");
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^<>'"])*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(str)) !== null) {
    const parent = stack[stack.length - 1];
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrStr = m[3] || "";
      const selfClose = Boolean(m[4]) || VOID_TAGS.has(tag);
      const attribs = {};
      const attrRe = /([a-zA-Z0-9_:@.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        const key = am[1].toLowerCase();
        const val = am[2] ?? am[3] ?? am[4] ?? "";
        attribs[key] = decodeEntities(val);
      }
      // HTML5 implicit end-tag rules (handles unclosed <p>, <li>, <h3>/<h4>, <a>, and unclosed inline formatting tags inside them)
      const P_CLOSERS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "ul", "ol", "table", "section", "article", "blockquote", "pre", "form"]);
      const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
      const INLINE_FMT = new Set(["a", "span", "strong", "b", "em", "i", "u", "s", "small", "big", "font", "mark", "code", "sub", "sup", "label"]);
      const shouldAutoClose = (openTag, nextTag) =>
        (openTag === "p" && P_CLOSERS.has(nextTag)) ||
        (HEADINGS.has(openTag) && (HEADINGS.has(nextTag) || nextTag === "hr" || nextTag === "div" || nextTag === "p")) ||
        (openTag === "li" && nextTag === "li") ||
        ((openTag === "td" || openTag === "th") && (nextTag === "td" || nextTag === "th" || nextTag === "tr")) ||
        (openTag === "tr" && nextTag === "tr") ||
        (openTag === "option" && nextTag === "option") ||
        (openTag === "a" && nextTag === "a");
      while (stack.length > 1) {
        let closeIdx = -1;
        for (let i = stack.length - 1; i > 0; i--) {
          const t = stack[i].tag;
          if (shouldAutoClose(t, tag)) {
            closeIdx = i;
            break;
          }
          if (!INLINE_FMT.has(t)) break;
        }
        if (closeIdx !== -1) {
          stack.length = closeIdx;
        } else {
          break;
        }
      }
      const actualParent = stack[stack.length - 1];
      const node = { type: "tag", tag, tagName: tag, name: tag, attribs, children: [], parent: actualParent };
      actualParent.children.push(node);
      if (!selfClose) {
        if (tag === "script" || tag === "style") {
          const endIdx = str.toLowerCase().indexOf(`</${tag}`, tokenRe.lastIndex);
          if (endIdx !== -1) {
            const inner = str.slice(tokenRe.lastIndex, endIdx);
            if (inner) node.children.push({ type: "text", data: inner, parent: node });
            const closeEnd = str.indexOf(">", endIdx);
            tokenRe.lastIndex = closeEnd !== -1 ? closeEnd + 1 : str.length;
          }
        } else {
          stack.push(node);
        }
      }
    } else if (m[5]) {
      parent.children.push({ type: "text", data: decodeEntities(m[5]), parent });
    }
  }
  return root;
}

function getText(node) {
  if (!node) return "";
  if (node.type === "text") return node.data || "";
  if (!node.children) return "";
  return node.children.map(getText).join("");
}

function getInnerHtml(node) {
  if (!node) return "";
  if (node.type === "text") return node.data || "";
  if (!node.children) return "";
  return node.children.map(serializeNode).join("");
}

function serializeNode(node) {
  if (node.type === "text") return node.data || "";
  if (node.type === "root") return getInnerHtml(node);
  const attrs = Object.entries(node.attribs || {})
    .map(([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`)
    .join("");
  if (VOID_TAGS.has(node.tag)) return `<${node.tag}${attrs}>`;
  return `<${node.tag}${attrs}>${getInnerHtml(node)}</${node.tag}>`;
}

function matchSimple(node, sel) {
  if (!node || node.type !== "tag") return false;
  let s = sel.trim();
  if (!s || s === "*") return true;

  const containsM = s.match(/:contains\((['"]?)(.*?)\1\)/);
  if (containsM) {
    if (!getText(node).includes(containsM[2])) return false;
    s = s.replace(containsM[0], "").trim();
    if (!s) return true;
  }

  const hasM = s.match(/:has\(([^)]+)\)/);
  if (hasM) {
    if (!querySelectorAll([node], hasM[1]).length) return false;
    s = s.replace(hasM[0], "").trim();
    if (!s) return true;
  }

  const notM = s.match(/:not\(([^)]+)\)/);
  if (notM) {
    if (matchSelector(node, notM[1])) return false;
    s = s.replace(notM[0], "").trim();
    if (!s) return true;
  }

  s = s.replace(/:(first-child|last-child|nth-child\([^)]*\)|first|last|odd|even|eq\(\d+\))/g, "").trim();
  if (!s) return true;

  const attrRe = /\[\s*([a-zA-Z0-9_:-]+)\s*(?:([*^$|~]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))(?:\s+([iIsS]))?)?\s*\]/g;
  let am;
  while ((am = attrRe.exec(s)) !== null) {
    const attrName = am[1].toLowerCase();
    const op = am[2];
    const rawExpected = am[3] ?? am[4] ?? (am[5] ? am[5].trim() : undefined);
    const ci = (am[6] || "").toLowerCase() === "i";
    const hasAttr = Object.prototype.hasOwnProperty.call(node.attribs || {}, attrName);
    if (!hasAttr) return false;
    if (op && rawExpected !== undefined) {
      let actual = String(node.attribs[attrName] ?? "");
      let expected = String(rawExpected);
      if (ci) { actual = actual.toLowerCase(); expected = expected.toLowerCase(); }
      if (op === "=" && actual !== expected) return false;
      if (op === "*=" && !actual.includes(expected)) return false;
      if (op === "^=" && !actual.startsWith(expected)) return false;
      if (op === "$=" && !actual.endsWith(expected)) return false;
      if (op === "~=" && !actual.split(/\s+/).includes(expected)) return false;
    }
  }
  s = s.replace(attrRe, "");

  const idM = s.match(/#([a-zA-Z0-9_-]+)/);
  if (idM && (node.attribs.id || "") !== idM[1]) return false;
  s = s.replace(/#[a-zA-Z0-9_-]+/g, "");

  const classes = [...s.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((x) => x[1]);
  if (classes.length) {
    const nodeClasses = new Set(String(node.attribs.class || "").split(/\s+/).filter(Boolean));
    for (const c of classes) if (!nodeClasses.has(c)) return false;
  }
  s = s.replace(/\.[a-zA-Z0-9_-]+/g, "").trim();

  if (s && s !== "*" && node.tag !== s.toLowerCase()) return false;
  return true;
}

function matchSelector(node, sel) {
  if (!sel) return true;
  const parts = splitSelectorSafe(String(sel), ",");
  return parts.some((p) => matchSimple(node, p));
}

function collectAll(root, out = []) {
  if (!root || !root.children) return out;
  for (const ch of root.children) {
    if (ch.type === "tag") {
      out.push(ch);
      collectAll(ch, out);
    }
  }
  return out;
}

function splitSelectorSafe(str, delimiter) {
  const out = [];
  let cur = "";
  let quote = null;
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === quote && str[i - 1] !== "\\") quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "(" || ch === "[") {
      depth++;
      cur += ch;
    } else if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && ((delimiter === "," && ch === ",") || (delimiter === " " && /\s/.test(ch)))) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else if (delimiter === " " && depth === 0 && ch === ">") {
      if (cur.trim()) out.push(cur.trim());
      out.push(">");
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function querySelectorAll(roots, selector) {
  if (!selector) return [];
  const parts = splitSelectorSafe(String(selector), ",");
  const seen = new Set();
  const finalRes = [];

  for (const part of parts) {
    const tokens = splitSelectorSafe(part, " ");
    let current = roots.slice();
    let directChild = false;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === ">") {
        directChild = true;
        continue;
      }
      const next = [];
      const nextSeen = new Set();
      for (const base of current) {
        const pool = directChild
          ? (base.children || []).filter((c) => c.type === "tag")
          : collectAll(base);
        for (const el of pool) {
          if (!nextSeen.has(el) && matchSimple(el, tok)) {
            nextSeen.add(el);
            next.push(el);
          }
        }
      }
      const eqM = tok.match(/:eq\((\d+)\)/);
      if (/:odd\b/.test(tok)) {
        current = next.filter((_, idx) => idx % 2 === 1);
      } else if (/:even\b/.test(tok)) {
        current = next.filter((_, idx) => idx % 2 === 0);
      } else if (/:first\b/.test(tok)) {
        current = next.length ? [next[0]] : [];
      } else if (/:last\b/.test(tok)) {
        current = next.length ? [next[next.length - 1]] : [];
      } else if (eqM) {
        const idx = Number(eqM[1]);
        current = idx >= 0 && idx < next.length ? [next[idx]] : [];
      } else {
        current = next;
      }
      directChild = false;
    }

    for (const el of current) {
      if (!seen.has(el)) {
        seen.add(el);
        finalRes.push(el);
      }
    }
  }
  return finalRes;
}

function createCheerio(html) {
  const doc = parseHtml(html);

  function wrap(nodes) {
    const arr = Array.isArray(nodes) ? nodes : nodes ? [nodes] : [];
    const obj = {
      length: arr.length,
      [Symbol.iterator]: function* () {
        for (let i = 0; i < arr.length; i++) yield arr[i];
      },
      find: (sel) => wrap(querySelectorAll(arr, sel)),
      filter: (sel) =>
        typeof sel === "function"
          ? wrap(arr.filter((n, i) => sel.call(n, i, n)))
          : wrap(arr.filter((n) => matchSelector(n, sel))),
      text: () => arr.map(getText).join(" ").trim(),
      html: () => (arr.length ? getInnerHtml(arr[0]) : ""),
      attr: (name) => {
        if (!arr.length) return undefined;
        if (name === undefined) return { ...(arr[0].attribs || {}) };
        return (arr[0].attribs || {})[String(name).toLowerCase()];
      },
      data: (name) => {
        if (!arr.length) return undefined;
        return (arr[0].attribs || {})[`data-${String(name).toLowerCase()}`];
      },
      val: () => (arr.length ? (arr[0].attribs || {}).value : undefined),
      first: () => wrap(arr.length ? [arr[0]] : []),
      last: () => wrap(arr.length ? [arr[arr.length - 1]] : []),
      eq: (i) => wrap(i >= 0 && i < arr.length ? [arr[i]] : []),
      slice: (s, e) => wrap(arr.slice(s, e)),
      children: (sel) => {
        const res = [];
        for (const n of arr) {
          for (const ch of n.children || []) {
            if (ch.type === "tag" && (!sel || matchSelector(ch, sel))) res.push(ch);
          }
        }
        return wrap(res);
      },
      parent: () => wrap(arr.map((n) => n.parent).filter((p) => p && p.type === "tag")),
      closest: (sel) => {
        const res = [];
        for (const n of arr) {
          let cur = n;
          while (cur && cur.type === "tag") {
            if (matchSelector(cur, sel)) {
              res.push(cur);
              break;
            }
            cur = cur.parent;
          }
        }
        return wrap(res);
      },
      next: (sel) => {
        const res = [];
        for (const n of arr) {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx !== -1 && idx + 1 < sibs.length) {
            const nxt = sibs[idx + 1];
            if (!sel || matchSelector(nxt, sel)) res.push(nxt);
          }
        }
        return wrap(res);
      },
      prev: (sel) => {
        const res = [];
        for (const n of arr) {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx > 0) {
            const prv = sibs[idx - 1];
            if (!sel || matchSelector(prv, sel)) res.push(prv);
          }
        }
        return wrap(res);
      },
      each: (cb) => {
        arr.forEach((n, i) => cb.call(n, i, n));
        return obj;
      },
      map: (cb) => {
        const mapped = arr.map((n, i) => cb.call(n, i, n));
        mapped.get = (i) => (i === undefined ? mapped : mapped[i]);
        mapped.toArray = () => mapped;
        return mapped;
      },
      get: (i) => (i === undefined ? arr : arr[i]),
      toArray: () => arr.map((n) => wrap([n])),
      hasClass: (c) => arr.some((n) => String(n.attribs?.class || "").split(/\s+/).includes(c)),
      addClass: (c) => {
        arr.forEach((n) => {
          if (!n.attribs) n.attribs = {};
          const set = new Set(String(n.attribs.class || "").split(/\s+/).filter(Boolean));
          String(c || "").split(/\s+/).filter(Boolean).forEach((x) => set.add(x));
          n.attribs.class = Array.from(set).join(" ");
        });
        return obj;
      },
      removeClass: (c) => {
        const rem = new Set(String(c || "").split(/\s+/).filter(Boolean));
        arr.forEach((n) => {
          if (!n.attribs || !n.attribs.class) return;
          n.attribs.class = String(n.attribs.class).split(/\s+/).filter((x) => x && !rem.has(x)).join(" ");
        });
        return obj;
      },
      remove: () => {
        arr.forEach((n) => {
          if (n && n.parent && Array.isArray(n.parent.children)) {
            const idx = n.parent.children.indexOf(n);
            if (idx !== -1) n.parent.children.splice(idx, 1);
          }
        });
        return obj;
      },
      empty: () => {
        arr.forEach((n) => {
          if (n && Array.isArray(n.children)) n.children.length = 0;
        });
        return obj;
      },
      replaceWith: (content) => {
        arr.forEach((n) => {
          if (!n || !n.parent || !Array.isArray(n.parent.children)) return;
          const idx = n.parent.children.indexOf(n);
          if (idx === -1) return;
          const parsed = typeof content === "string" ? parseHtml(content).children : [];
          parsed.forEach((p) => { p.parent = n.parent; });
          n.parent.children.splice(idx, 1, ...parsed);
        });
        return obj;
      },
      clone: () => {
        const deepClone = (node, parent = null) => {
          const copy = { ...node, attribs: { ...(node.attribs || {}) }, parent };
          if (Array.isArray(node.children)) copy.children = node.children.map((ch) => deepClone(ch, copy));
          return copy;
        };
        return wrap(arr.map((n) => deepClone(n, null)));
      },
      contents: () => {
        const out = [];
        arr.forEach((n) => { (n.children || []).forEach((ch) => out.push(ch)); });
        return wrap(out);
      },
      siblings: (sel) => {
        const out = [];
        arr.forEach((n) => {
          (n.parent?.children || []).forEach((sib) => {
            if (sib !== n && sib.type === "tag" && (!sel || matchSelector(sib, sel))) out.push(sib);
          });
        });
        return wrap(out);
      },
      parents: (sel) => {
        const out = [];
        const seen = new Set();
        arr.forEach((n) => {
          let cur = n.parent;
          while (cur && cur.type === "tag") {
            if (!seen.has(cur) && (!sel || matchSelector(cur, sel))) { seen.add(cur); out.push(cur); }
            cur = cur.parent;
          }
        });
        return wrap(out);
      },
      nextAll: (sel) => {
        const out = [];
        arr.forEach((n) => {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx !== -1) {
            for (let i = idx + 1; i < sibs.length; i++) {
              if (!sel || matchSelector(sibs[i], sel)) out.push(sibs[i]);
            }
          }
        });
        return wrap(out);
      },
      nextUntil: (sel, filterSel) => {
        const out = [];
        arr.forEach((n) => {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx !== -1) {
            for (let i = idx + 1; i < sibs.length; i++) {
              if (sel && matchSelector(sibs[i], sel)) break;
              if (!filterSel || matchSelector(sibs[i], filterSel)) out.push(sibs[i]);
            }
          }
        });
        return wrap(out);
      },
      prevUntil: (sel, filterSel) => {
        const out = [];
        arr.forEach((n) => {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx > 0) {
            for (let i = idx - 1; i >= 0; i--) {
              if (sel && matchSelector(sibs[i], sel)) break;
              if (!filterSel || matchSelector(sibs[i], filterSel)) out.push(sibs[i]);
            }
          }
        });
        return wrap(out);
      },
      prevAll: (sel) => {
        const out = [];
        arr.forEach((n) => {
          const sibs = (n.parent?.children || []).filter((c) => c.type === "tag");
          const idx = sibs.indexOf(n);
          if (idx > 0) {
            for (let i = idx - 1; i >= 0; i--) {
              if (!sel || matchSelector(sibs[i], sel)) out.push(sibs[i]);
            }
          }
        });
        return wrap(out);
      },
      not: (sel) =>
        typeof sel === "function"
          ? wrap(arr.filter((n, i) => !sel.call(n, i, n)))
          : wrap(arr.filter((n) => !matchSelector(n, sel))),
      add: (sel, ctx) => {
        const seen = new Set(arr);
        const combined = arr.slice();
        const pushNode = (n) => {
          if (n && n.type === "tag" && !seen.has(n)) {
            seen.add(n);
            combined.push(n);
          }
        };
        if (typeof sel === "string") {
          if (sel.trim().startsWith("<")) parseHtml(sel).children.forEach(pushNode);
          else querySelectorAll(ctx ? (Array.isArray(ctx) ? ctx : [ctx]) : [doc], sel).forEach(pushNode);
        } else if (Array.isArray(sel)) sel.forEach(pushNode);
        else if (sel && typeof sel.length === "number") for (let i = 0; i < sel.length; i++) pushNode(sel[i]);
        else if (sel) pushNode(sel);
        return wrap(combined);
      },
      prop: (name) => {
        if (!arr.length) return undefined;
        const k = String(name || "").toLowerCase();
        if (k === "tagname" || k === "nodename") return (arr[0].tag || "").toUpperCase();
        if (k === "innerhtml") return getInnerHtml(arr[0]);
        if (k === "outerhtml") return serializeNode(arr[0]);
        if (k === "textcontent") return getText(arr[0]);
        return (arr[0].attribs || {})[k];
      },
      index: () => {
        if (!arr.length || !arr[0].parent) return -1;
        const sibs = (arr[0].parent.children || []).filter((c) => c.type === "tag");
        return sibs.indexOf(arr[0]);
      },
      end: () => wrap([]),
      is: (sel) => arr.some((n) => matchSelector(n, sel)),
      attribs: arr[0]?.attribs || {},
    };
    arr.forEach((n, i) => {
      obj[i] = n;
    });
    return obj;
  }

  const $ = function (selector, context) {
    if (!selector) return wrap([]);
    if (typeof selector === "string") {
      if (selector.trim().startsWith("<")) return wrap(parseHtml(selector).children);
      const roots = context ? (Array.isArray(context) ? context : (context.type ? [context] : (typeof context.length === "number" ? Array.from(context) : [doc]))) : [doc];
      return wrap(querySelectorAll(roots, selector));
    }
    if (selector.type) return wrap([selector]);
    if (typeof selector.length === "number") return wrap(Array.from(selector));
    return wrap([]);
  };
  $.html = (target) => (target ? wrap(target).html() : getInnerHtml(doc));
  $.text = (target) => (target ? wrap(target).text() : getText(doc));
  $.root = () => wrap([doc]);
  return $;
}

function createCookieJar() {
  const store = new Map(); // host -> Map(name -> value)
  return {
    save(url, setCookieHeaders) {
      if (!setCookieHeaders || !setCookieHeaders.length) return;
      let host = "";
      try { host = new URL(url).hostname.toLowerCase(); } catch { return; }
      if (!store.has(host)) store.set(host, new Map());
      const jar = store.get(host);
      for (const raw of setCookieHeaders) {
        const first = String(raw || "").split(";")[0].trim();
        const eq = first.indexOf("=");
        if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
      }
    },
    getMap(url) {
      let host = "";
      try { host = new URL(url).hostname.toLowerCase(); } catch { return {}; }
      const out = {};
      for (const [h, jar] of store.entries()) {
        if (host === h || host.endsWith("." + h)) {
          for (const [k, v] of jar.entries()) out[k] = v;
        }
      }
      return out;
    },
    getHeader(url) {
      const m = this.getMap(url);
      return Object.entries(m).map(([k, v]) => `${k}=${v}`).join("; ");
    },
  };
}

function createAxios(defaultConfig = {}, cookieJar = createCookieJar()) {
  const baseHeaders = { common: {}, get: {}, post: {}, ...(defaultConfig.headers || {}) };
  const reqInterceptors = [];
  const resInterceptors = [];

  async function request(urlOrConfig, maybeConfig = {}) {
    let cfg =
      typeof urlOrConfig === "string"
        ? { ...defaultConfig, ...maybeConfig, url: urlOrConfig }
        : { ...defaultConfig, ...(urlOrConfig || {}) };

    const mergedHdrs = {
      ...(baseHeaders.common || {}),
      ...baseHeaders,
      ...(cfg.headers || {}),
    };
    delete mergedHdrs.common;
    delete mergedHdrs.get;
    delete mergedHdrs.post;
    cfg.headers = mergedHdrs;

    for (const pair of reqInterceptors) {
      if (pair && typeof pair.fulfilled === "function") {
        cfg = await pair.fulfilled(cfg);
      }
    }

    let finalUrl = cfg.url || "";
    const effectiveBase = cfg.baseURL || defaultConfig.baseURL || "";
    if (effectiveBase && !/^https?:\/\//i.test(finalUrl)) {
      finalUrl = effectiveBase.replace(/\/+$/, "") + "/" + finalUrl.replace(/^\/+/, "");
    }
    if (cfg.params && typeof cfg.params === "object") {
      const u = new URL(finalUrl);
      for (const [k, v] of Object.entries(cfg.params)) {
        if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
      }
      finalUrl = u.toString();
    }

    const headers = {
      "User-Agent": CHROME_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      ...(cfg.headers || {}),
    };
    const jarCookie = cookieJar.getHeader(finalUrl);
    if (jarCookie && !headers.Cookie && !headers.cookie) {
      headers.Cookie = jarCookie;
    }

    const method = (cfg.method || "GET").toUpperCase();
    const disableRedirect = cfg.maxRedirects === 0 || cfg.maxRedirects === "0";
    const fetchOpts = { method, headers, redirect: disableRedirect ? "manual" : "follow" };
    if (cfg.data !== undefined && cfg.data !== null && method !== "GET" && method !== "HEAD") {
      if (cfg.data instanceof URLSearchParams) {
        fetchOpts.body = cfg.data.toString();
        if (!headers["Content-Type"] && !headers["content-type"]) {
          headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
        }
      } else if (typeof cfg.data === "string" || cfg.data instanceof ArrayBuffer || ArrayBuffer.isView(cfg.data)) {
        fetchOpts.body = cfg.data;
      } else {
        fetchOpts.body = JSON.stringify(cfg.data);
        if (!headers["Content-Type"] && !headers["content-type"]) {
          headers["Content-Type"] = "application/json";
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeout || 20000);
    fetchOpts.signal = controller.signal;
    try {
      const resp = await fetch(finalUrl, fetchOpts);
      const setCookies = typeof resp.headers.getSetCookie === "function"
        ? resp.headers.getSetCookie()
        : (resp.headers.get("set-cookie") ? [resp.headers.get("set-cookie")] : []);
      cookieJar.save(resp.url || finalUrl, setCookies);

      let data;
      if (cfg.responseType === "arraybuffer") {
        data = await resp.arrayBuffer();
      } else {
        const text = await resp.text();
        data = text;
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (cfg.responseType !== "text" && (ct.includes("json") || text.trim().startsWith("{") || text.trim().startsWith("["))) {
          try { data = JSON.parse(text); } catch {}
        }
      }
      const respHeaders = {};
      resp.headers.forEach((v, k) => { respHeaders[k] = v; });
      let resultObj = {
        data,
        status: resp.status,
        statusText: resp.statusText,
        headers: respHeaders,
        request: { responseURL: resp.url || finalUrl, res: { responseUrl: resp.url || finalUrl } },
        config: cfg,
      };
      const validateStatus = typeof cfg.validateStatus === "function"
        ? cfg.validateStatus
        : (s) => s >= 200 && s < 300;
      if (!validateStatus(resp.status)) {
        const err = new Error(`Request failed with status code ${resp.status}`);
        err.isAxiosError = true;
        err.response = resultObj;
        err.status = resp.status;
        err.config = cfg;
        throw err;
      }
      for (const pair of resInterceptors) {
        if (pair && typeof pair.fulfilled === "function") {
          resultObj = await pair.fulfilled(resultObj);
        }
      }
      return resultObj;
    } catch (err) {
      let curErr = err;
      for (const pair of resInterceptors) {
        if (pair && typeof pair.rejected === "function") {
          try { return await pair.rejected(curErr); } catch (nextErr) { curErr = nextErr; }
        }
      }
      throw curErr;
    } finally {
      clearTimeout(timer);
    }
  }

  const inst = (urlOrCfg, cfg) => request(urlOrCfg, cfg);
  inst.request = request;
  inst.get = (url, cfg) => request(url, { ...(cfg || {}), method: "GET" });
  inst.post = (url, data, cfg) => request(url, { ...(cfg || {}), method: "POST", data });
  inst.put = (url, data, cfg) => request(url, { ...(cfg || {}), method: "PUT", data });
  inst.delete = (url, cfg) => request(url, { ...(cfg || {}), method: "DELETE" });
  inst.head = (url, cfg) => request(url, { ...(cfg || {}), method: "HEAD" });
  inst.patch = (url, data, cfg) => request(url, { ...(cfg || {}), method: "PATCH", data });
  inst.create = (c) => createAxios({ ...defaultConfig, ...(c || {}) }, cookieJar);
  inst.defaults = { headers: baseHeaders };
  inst.interceptors = {
    request: {
      use: (fulfilled, rejected) => { reqInterceptors.push({ fulfilled, rejected }); return reqInterceptors.length - 1; },
      eject: (id) => { reqInterceptors[id] = null; },
    },
    response: {
      use: (fulfilled, rejected) => { resInterceptors.push({ fulfilled, rejected }); return resInterceptors.length - 1; },
      eject: (id) => { resInterceptors[id] = null; },
    },
  };
  return inst;
}

async function main() {
  let raw = "";
  for await (const chunk of _stdin) raw += chunk;
  const payload = JSON.parse(raw || "{}");
  const { action, modules = {}, baseUrls = {}, params = {}, providerValue = "" } = payload;

  // Browser-compatible globals expected by Vega scrapers (mirrors Android VegaCompatJs)
  globalThis.window = globalThis;
  globalThis.self = globalThis;
  globalThis.process = _safeProcess;
  globalThis.atob = globalThis.atob || ((b64) => Buffer.from(String(b64), "base64").toString("binary"));
  globalThis.btoa = globalThis.btoa || ((str) => Buffer.from(String(str), "binary").toString("base64"));

  const cookieJar = createCookieJar();
  const axios = createAxios({}, cookieJar);
  const cheerio = { load: (html) => createCheerio(html) };
  const kvStore = (() => {
    const map = new Map();
    return {
      get: async (k) => (map.has(String(k)) ? map.get(String(k)) : undefined),
      set: async (k, v) => { if (v === undefined) map.delete(String(k)); else map.set(String(k), v); },
      delete: async (k) => map.delete(String(k)),
      remove: async (k) => map.delete(String(k)),
      keys: async () => Array.from(map.keys()),
      clear: async () => map.clear(),
    };
  })();

  const commonHeaders = {
    "User-Agent": CHROME_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
  };

  const providerContext = {
    axios,
    fetch,
    cheerio,
    kvStore,
    Buffer,
    providerValue,
    commonHeaders,
    getBaseUrl: async (name) => {
      const key = String(name || providerValue).trim();
      if (baseUrls[key]) return baseUrls[key];
      const lower = key.toLowerCase();
      const norm = lower.replace(/[^a-z0-9]/g, "");
      for (const [k, v] of Object.entries(baseUrls)) {
        const kl = k.toLowerCase();
        if (kl === lower || kl.replace(/[^a-z0-9]/g, "") === norm) return v;
      }
      return `https://${key}.com`;
    },
    getCookies: async (url) => cookieJar.getMap(url),
    openWebView: async (url, options = {}) => {
      try {
        const res = await axios.get(String(url || ""), {
          headers: { ...commonHeaders, ...(options?.headers || {}) },
          responseType: "text",
          timeout: Math.min(Number(options?.timeoutMs || 18000), 25000),
        });
        const finalUrl = res.request?.responseURL || String(url || "");
        const cookieMap = cookieJar.getMap(finalUrl);
        const cookieStr = cookieJar.getHeader(finalUrl);
        return {
          data: typeof res.data === "string" ? res.data : JSON.stringify(res.data),
          cookies: cookieStr,
          cookie: cookieStr,
          cookieMap,
          userAgent: CHROME_UA,
          url: finalUrl,
        };
      } catch {
        return { data: "", cookies: "", cookie: "", cookieMap: {}, userAgent: CHROME_UA, url: String(url || "") };
      }
    },
    Crypto: {
      digestStringAsync: async (algo, data) => {
        const a = String(algo || "sha256").toLowerCase().replace("-", "");
        return crypto.createHash(a).update(String(data ?? "")).digest("hex");
      },
      digest: async (algo, data) => {
        const a = String(algo || "sha256").toLowerCase().replace("-", "");
        const buf = Buffer.isBuffer(data) || ArrayBuffer.isView(data) || data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Buffer.from(String(data ?? ""), "utf8");
        const out = crypto.createHash(a).update(buf).digest();
        return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
      },
      getRandomValues: (typedArray) => crypto.randomFillSync(typedArray),
      randomUUID: () => crypto.randomUUID(),
      CryptoDigestAlgorithm: { SHA1: "SHA-1", SHA256: "SHA-256", SHA384: "SHA-384", SHA512: "SHA-512", MD5: "MD5" },
      CryptoEncoding: { HEX: "hex", BASE64: "base64" },
    },
  };

  globalThis.providerContext = providerContext;
  globalThis.Crypto = providerContext.Crypto;

  const loaded = {};
  const pGlobal = {};
  const requireShim = (id) => {
    const m = String(id || "").trim();
    if (m === "axios") return axios;
    if (m === "cheerio") return cheerio;
    if (m === "buffer" || m === "node:buffer") return { Buffer };
    if (m === "url" || m === "node:url") return { URL, URLSearchParams };
    if (m.includes("crypto")) return providerContext.Crypto;
    return {};
  };

  for (const [modName, code] of Object.entries(modules)) {
    if (!code) continue;
    const exports = {};
    const module = { exports };
    try {
      const fn = new Function(
        "exports",
        "module",
        "require",
        "providerContext",
        "providerGlobal",
        "fetch",
        "AbortController",
        "global",
        "window",
        "self",
        "process",
        code
      );
      fn(exports, module, requireShim, providerContext, pGlobal, fetch, AbortController, globalThis, globalThis, globalThis, _safeProcess);
      let exp = module.exports;
      if (exp && exp.__esModule && exp.default && typeof exp.default === "object") {
        exp = Object.assign({}, exp, exp.default);
      }
      loaded[modName] = exp;
    } catch (e) {
      loaded[modName] = { __error: String(e) };
    }
  }

  const resolveExport = (m, names, allowAny = false) => {
    if (!m) return null;
    if (typeof m === "function") return m;
    for (const n of names) {
      if (typeof m[n] === "function") return m[n];
      if (m.default && typeof m.default[n] === "function") return m.default[n];
    }
    if (typeof m.default === "function") return m.default;
    if (allowAny) {
      for (const [k, v] of Object.entries(m)) {
        if (k !== "default" && typeof v === "function") return v;
      }
    }
    return null;
  };

  const attachJarCookies = (streams) =>
    (streams || []).map((s) => {
      if (!s || typeof s !== "object" || !s.link) return s;
      const hdrs = { ...(s.headers && typeof s.headers === "object" ? s.headers : {}) };
      const hasCookie = Object.keys(hdrs).some((k) => k.toLowerCase() === "cookie");
      if (!hasCookie && /^https?:\/\//i.test(String(s.link))) {
        const jarHdr = cookieJar.getHeader(String(s.link));
        if (jarHdr) hdrs.Cookie = jarHdr;
      }
      return Object.keys(hdrs).length ? { ...s, headers: hdrs } : s;
    });

  const signal = new AbortController().signal;
  let result = null;

  if (action === "catalog") {
    const mod = loaded.catalog || {};
    let catalog = [];
    let genres = [];
    const catFn = resolveExport(mod, ["getCatalog"]);
    if (catFn) {
      const r = await catFn({ providerContext, signal });
      if (Array.isArray(r)) catalog = r;
      else if (r) { catalog = r.catalog || []; genres = r.genres || []; }
    } else if (mod.catalog || mod.default?.catalog) {
      const cSrc = mod.catalog || mod.default.catalog;
      catalog = typeof cSrc === "function" ? await cSrc({ providerContext, signal }) : cSrc;
    } else if (Array.isArray(mod) || Array.isArray(mod.default)) {
      catalog = Array.isArray(mod) ? mod : mod.default;
    }
    if (!genres.length && (mod.genres || mod.default?.genres)) {
      const gSrc = mod.genres || mod.default.genres;
      genres = typeof gSrc === "function" ? await gSrc({ providerContext, signal }) : gSrc;
    }
    result = { catalog: catalog || [], genres: genres || [] };
  } else if (action === "posts") {
    const mod = loaded.posts || {};
    const fn = resolveExport(mod, ["getPosts"]);
    result = typeof fn === "function"
      ? (await fn({ filter: params.filter || "", page: params.page || 1, provider: providerValue, providerValue, signal, providerContext })) || []
      : [];
  } else if (action === "search") {
    const mod = loaded.posts || {};
    let fn = resolveExport(mod, ["getSearchPosts"]);
    let args = { searchQuery: params.query || "", page: params.page || 1, provider: providerValue, providerValue, signal, providerContext };
    if (!fn) {
      fn = resolveExport(mod, ["getPosts"]);
      args = { filter: params.query || "", page: params.page || 1, provider: providerValue, providerValue, signal, providerContext };
    }
    result = typeof fn === "function" ? (await fn(args)) || [] : [];
  } else if (action === "meta") {
    const mod = loaded.meta || {};
    const fn = resolveExport(mod, ["getMeta"]);
    result = typeof fn === "function"
      ? (await fn({ link: params.link || "", provider: providerValue, providerValue, providerContext, signal })) || {}
      : {};
  } else if (action === "episodes") {
    const mod = loaded.episodes || {};
    const fn = resolveExport(mod, ["getEpisodes", "getEpisodeLinks", "episodes", "episodeLinks"], true);
    const epUrl = params.url || "";
    let rawRes = [];
    if (typeof fn === "function") {
      try {
        rawRes = await fn({
          url: epUrl,
          link: epUrl,
          episodesLink: epUrl,
          provider: providerValue,
          providerValue,
          providerContext,
          signal,
        });
      } catch (objErr) {
        if (objErr instanceof TypeError) {
          rawRes = await fn(epUrl, providerContext);
        } else {
          throw objErr;
        }
      }
      if (!rawRes || (Array.isArray(rawRes) && rawRes.length === 0)) {
        try {
          const positional = await fn(epUrl, providerContext);
          if (Array.isArray(positional) && positional.length > 0) {
            rawRes = positional;
          }
        } catch {}
      }
    }
    const list = Array.isArray(rawRes)
      ? rawRes
      : (rawRes?.episodes || rawRes?.linkList || rawRes?.links || rawRes?.data || rawRes?.results || rawRes?.items || []);
    result = (Array.isArray(list) ? list : [])
      .filter((it) => it && typeof it === "object")
      .map((it, idx) => ({
        title: it.title || it.name || it.label || it.episodeTitle || `Episode ${idx + 1}`,
        link: it.link || it.url || it.episodeLink || it.sourceLink || it.href || it.streamLink || it.episodesLink || "",
        episodesLink: it.episodesLink || undefined,
        directLinks: it.directLinks || undefined,
      }))
      .filter((it) => it.link || (Array.isArray(it.directLinks) && it.directLinks.length > 0));
  } else if (action === "stream") {
    const rawLink = String(params.link || "").trim();
    const isDirectMedia = (u) => /^https?:\/\/.*\.(mp4|mkv|webm|m3u8|mpd|ts)(\?|#|$)/i.test(String(u || "").trim());
    if (isDirectMedia(rawLink)) {
      result = [{ server: "Direct", link: rawLink, type: rawLink.toLowerCase().includes(".m3u8") ? "m3u8" : "mp4" }];
    } else {
      let directJsonUrl = "";
      let directJsonTitle = "Direct";
      if (rawLink.startsWith("{")) {
        try {
          const parsed = JSON.parse(rawLink);
          const candidate = parsed?.url || parsed?.link || "";
          if (isDirectMedia(candidate)) {
            directJsonUrl = String(candidate).trim();
            directJsonTitle = parsed?.title || parsed?.server || "Direct";
          }
        } catch {}
      }
      if (directJsonUrl) {
        result = [{ server: directJsonTitle, link: directJsonUrl, type: directJsonUrl.toLowerCase().includes(".m3u8") ? "m3u8" : "mp4" }];
      } else {
        const mod = loaded.stream || {};
        const fn = resolveExport(mod, ["getStream"], true);
        const invokeStream = async (t) => {
          if (typeof fn !== "function") return { streams: [], hardFail: false };
          try {
            const out = await fn({
              link: rawLink,
              type: t,
              isDownload: Boolean(params.isDownload),
              provider: providerValue,
              providerValue,
              signal,
              providerContext,
            });
            const arr = Array.isArray(out) ? out : (out && typeof out === "object" && out.link ? [out] : []);
            return { streams: arr, hardFail: false };
          } catch (e) {
            const st = e?.response?.status ?? e?.status;
            const msg = String(e?.message || e || "");
            const hardFail = st === 400 || st === 403 || (typeof st === "number" && st >= 500) ||
              /timeout|abort|ECONNREFUSED|ENOTFOUND|HTTP 5\d\d|HTTP 403/i.test(msg);
            return { streams: [], hardFail };
          }
        };
        const primaryType = params.type || "movie";
        const first = await invokeStream(primaryType);
        let streams = first.streams;
        if (!streams.length && !first.hardFail && rawLink) {
          const altType = primaryType === "series" ? "movie" : "series";
          streams = (await invokeStream(altType)).streams;
        }
        result = attachJarCookies(streams);
      }
    }
  }

  _stdoutWrite(JSON.stringify({ ok: true, result }));
}

main().catch((err) => {
  _stdoutWrite(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  _procExit(0);
});
