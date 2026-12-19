const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "default"
]);

const NON_REGEX_PRECEDING_PUNCT = new Set([")", "]", "}", "++", "--"]);

function canFollowWithRegexLiteral(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === "ident") {
    return REGEX_PRECEDING_KEYWORDS.has(prevToken.value);
  }
  if (prevToken.type === "punct") {
    return !NON_REGEX_PRECEDING_PUNCT.has(prevToken.value);
  }
  return false;
}

function tryScanSameLineRegexEnd(source, slashIdx) {
  let i = slashIdx + 1;
  let inCharClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\r" || ch === "\n") return -1;
    if (ch === "\\") {
      if (
        i + 1 >= source.length ||
        source[i + 1] === "\r" ||
        source[i + 1] === "\n"
      ) {
        return -1;
      }
      i += 2;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      i += 1;
      continue;
    }
    if (ch === "]" && inCharClass) {
      inCharClass = false;
      i += 1;
      continue;
    }
    if (ch === "/" && !inCharClass) {
      let end = i + 1;
      while (end < source.length && /[A-Za-z]/.test(source[end])) end += 1;
      return end;
    }
    i += 1;
  }
  return -1;
}

export function lexCodeAndStripComments(source) {
  const out = [];
  const tokens = [];
  const templateExprBraces = [];
  let i = 0;
  let line = 1;

  const scanTemplateSegment = (isHead) => {
    const startLine = line;
    let raw = "`";
    out.push("`");
    i += 1;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        raw += ch;
        out.push(ch);
        i += 1;
        if (i < source.length) {
          if (source[i] === "\n") line += 1;
          raw += source[i];
          out.push(source[i]);
          i += 1;
        }
        continue;
      }
      if (ch === "`") {
        raw += "`";
        out.push("`");
        i += 1;
        tokens.push({
          type: isHead ? "template_static" : "template_tail",
          value: raw,
          line: startLine
        });
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        raw += "${";
        out.push("$", "{");
        i += 2;
        tokens.push({
          type: isHead ? "template_head" : "template_middle",
          value: raw,
          line: startLine
        });
        templateExprBraces.push(1);
        return;
      }
      if (ch === "\n") line += 1;
      raw += ch;
      out.push(ch);
      i += 1;
    }
    tokens.push({
      type: isHead ? "template_static" : "template_tail",
      value: raw,
      line: startLine
    });
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "\n") {
      line += 1;
      out.push("\n");
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      out.push(" ", " ");
      i += 2;
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") {
          line += 1;
          out.push("\n");
        } else if (source[i] === "\r") {
          out.push("\r");
        } else {
          out.push(" ");
        }
        i += 1;
      }
      if (i < source.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      let val = quote;
      out.push(quote);
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          val += c;
          out.push(c);
          i += 1;
          if (i < source.length) {
            if (source[i] === "\n") line += 1;
            val += source[i];
            out.push(source[i]);
            i += 1;
          }
          continue;
        }
        if (c === "\n") line += 1;
        val += c;
        out.push(c);
        i += 1;
        if (c === quote || c === "\n") break;
      }
      tokens.push({ type: "string", value: val, line: startLine });
      continue;
    }
    if (ch === "`") {
      scanTemplateSegment(true);
      continue;
    }
    if (ch === "{") {
      if (templateExprBraces.length > 0) {
        templateExprBraces[templateExprBraces.length - 1] += 1;
      }
      out.push(ch);
      tokens.push({ type: "punct", value: "{", line });
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (templateExprBraces.length > 0) {
        templateExprBraces[templateExprBraces.length - 1] -= 1;
        if (templateExprBraces[templateExprBraces.length - 1] === 0) {
          templateExprBraces.pop();
          scanTemplateSegment(false);
          continue;
        }
      }
      out.push(ch);
      tokens.push({ type: "punct", value: "}", line });
      i += 1;
      continue;
    }
    if (ch === "/") {
      const prevTok = tokens[tokens.length - 1];
      const regexEnd = canFollowWithRegexLiteral(prevTok)
        ? tryScanSameLineRegexEnd(source, i)
        : -1;
      if (regexEnd > i) {
        const rawRe = source.slice(i, regexEnd);
        out.push(rawRe);
        tokens.push({ type: "regex", value: rawRe, line });
        i = regexEnd;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      const ident = source.slice(start, i);
      out.push(ident);
      tokens.push({ type: "ident", value: ident, line });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9A-Za-z_.]/.test(source[i])) i += 1;
      const num = source.slice(start, i);
      out.push(num);
      tokens.push({ type: "number", value: num, line });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    let punct = ch;
    if (three === "===" || three === "!==" || three === ">>>" || three === "...") {
      punct = three;
    } else if (
      two === "?." ||
      two === "+=" ||
      two === "-=" ||
      two === "*=" ||
      two === "/=" ||
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">=" ||
      two === "=>" ||
      two === "&&" ||
      two === "||" ||
      two === "??" ||
      two === "++" ||
      two === "--"
    ) {
      punct = two;
    }
    out.push(punct);
    tokens.push({ type: "punct", value: punct, line });
    i += punct.length;
  }

  return { stripped: out.join(""), tokens };
}

export function stripCodeCommentsPreservingLiterals(source) {
  return lexCodeAndStripComments(source).stripped;
}
