/**
 * Minimal, dependency-free Markdown -> safe HTML renderer.
 *
 * The whole input is HTML-escaped before any markdown syntax is interpreted,
 * so raw HTML/script from a model response can never reach the DOM. This is
 * intentionally not a full CommonMark implementation - just enough for chat
 * responses (headings, lists, tables, code blocks, inline code, bold/italic,
 * safe links).
 */
(function (global) {
  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderInline(text) {
    // `text` is already HTML-escaped. Only http(s) links are allowed.
    text = text.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      function (_, label, url) {
        return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
      }
    );
    text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    text = text.replace(/(^|[^\w_])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>");
    return text;
  }

  function splitTableRow(line) {
    var trimmed = line.trim();
    if (trimmed.indexOf("|") === 0) trimmed = trimmed.slice(1);
    if (trimmed.lastIndexOf("|") === trimmed.length - 1 && trimmed.length > 0) {
      trimmed = trimmed.slice(0, -1);
    }
    return trimmed.split("|").map(function (c) {
      return c.trim();
    });
  }

  // Unique marker used to protect fenced code blocks from block/inline markdown
  // processing. Built from String.fromCharCode so there is no ambiguity about
  // the literal bytes in this source file.
  var MARK_CHAR = String.fromCharCode(0);
  function markerFor(idx) {
    return MARK_CHAR + "CODEBLOCK" + idx + MARK_CHAR;
  }
  var MARKER_RE_GLOBAL = new RegExp(MARK_CHAR + "CODEBLOCK(\\d+)" + MARK_CHAR, "g");
  var MARKER_RE_EXACT = new RegExp("^" + MARK_CHAR + "CODEBLOCK(\\d+)" + MARK_CHAR + "$");

  function renderBlock(text) {
    var lines = text.split("\n");
    var html = "";
    var i = 0;
    var paragraphBuf = [];

    function flushParagraph() {
      if (paragraphBuf.length) {
        html += "<p>" + renderInline(paragraphBuf.join(" ")) + "</p>";
        paragraphBuf = [];
      }
    }

    while (i < lines.length) {
      var line = lines[i];

      if (MARKER_RE_EXACT.test(line.trim())) {
        flushParagraph();
        html += line.trim();
        i++;
        continue;
      }

      var heading = line.match(/^(#{1,3})\s+(.*)$/);
      if (heading) {
        flushParagraph();
        var level = heading[1].length;
        html += "<h" + level + ">" + renderInline(heading[2]) + "</h" + level + ">";
        i++;
        continue;
      }

      if (/^>\s?/.test(line)) {
        flushParagraph();
        var quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        html += "<blockquote>" + renderInline(quoteLines.join(" ")) + "</blockquote>";
        continue;
      }

      var isSeparatorRow = function (l) {
        return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
      };
      if (line.indexOf("|") !== -1 && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
        flushParagraph();
        var headerCells = splitTableRow(line);
        i += 2;
        var bodyRows = [];
        while (i < lines.length && lines[i].indexOf("|") !== -1 && lines[i].trim() !== "") {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        html += "<table><thead><tr>";
        html += headerCells
          .map(function (c) {
            return "<th>" + renderInline(c) + "</th>";
          })
          .join("");
        html += "</tr></thead>";
        if (bodyRows.length) {
          html += "<tbody>";
          html += bodyRows
            .map(function (r) {
              return (
                "<tr>" +
                r
                  .map(function (c) {
                    return "<td>" + renderInline(c) + "</td>";
                  })
                  .join("") +
                "</tr>"
              );
            })
            .join("");
          html += "</tbody>";
        }
        html += "</table>";
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        flushParagraph();
        var ulItems = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          ulItems.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
          i++;
        }
        html +=
          "<ul>" +
          ulItems
            .map(function (it) {
              return "<li>" + renderInline(it) + "</li>";
            })
            .join("") +
          "</ul>";
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        flushParagraph();
        var olItems = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          olItems.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
          i++;
        }
        html +=
          "<ol>" +
          olItems
            .map(function (it) {
              return "<li>" + renderInline(it) + "</li>";
            })
            .join("") +
          "</ol>";
        continue;
      }

      if (line.trim() === "") {
        flushParagraph();
        i++;
        continue;
      }

      paragraphBuf.push(line.trim());
      i++;
    }

    flushParagraph();
    return html;
  }

  function renderMarkdown(raw) {
    if (!raw) return "";

    var codeBlocks = [];
    var text = raw.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, function (_, lang, code) {
      var idx = codeBlocks.length;
      codeBlocks.push({ lang: lang.trim(), code: code.replace(/\n$/, "") });
      return markerFor(idx);
    });

    text = escapeHtml(text);
    var html = renderBlock(text);

    html = html.replace(MARKER_RE_GLOBAL, function (_, idx) {
      var block = codeBlocks[parseInt(idx, 10)];
      var escapedCode = escapeHtml(block.code);
      var langLabel = block.lang
        ? '<span class="code-lang">' + escapeHtml(block.lang) + "</span>"
        : "";
      return "<pre>" + langLabel + "<code>" + escapedCode + "</code></pre>";
    });

    return html;
  }

  global.renderMarkdown = renderMarkdown;
})(window);
