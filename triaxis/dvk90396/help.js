// Renders a Markdown help file, either into the docked #help-panel on the demo
// page (index.html) or as the whole page in its own window (help.html).
//
// The panel is deliberately not modal: the page stays usable next to it, so
// the presenter can read a step and do it at the same time. "Open in new
// window" moves the help to help.html for a second screen and closes the panel
// so the demo gets its full width back.
//
// The .md file is fetched at click time rather than inlined, so the document on
// disk stays the single source of truth and cannot drift from the GUI. This only
// works when the page is served over http(s) - which it already must be, because
// Web Serial requires a secure context. Opened straight off the filesystem the
// fetch is blocked and the panel says so rather than failing silently.

const HELP_SOURCE = 'dvk_help_readme.md';
const HELP_WINDOW_URL = 'help.html';
// A fixed name makes a second click reuse (and raise) the same window.
const HELP_WINDOW_NAME = 'dvk90396-help';

// Escapes only the angle brackets. `&` is left alone on purpose: the help text
// uses entities such as `&plusmn;` and bare ampersands, both of which render
// correctly as-is.
function escapeHtml(text) {
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// For attribute values (image src, alt, title): quotes too, so a caption with
// a `"` cannot break out of the attribute.
function escapeAttr(text) {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

// A picture on its own line: ![alt](path "optional caption"). The path is
// relative to the .md file, which sits beside index.html and help.html, so it
// resolves the same in the docked panel and in the pop-out window. The caption
// is the title if given, otherwise the alt text. Clicking opens it full size.
// (The same as ../mlx90396/help.js.)
const IMAGE_LINE = /^!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"([^"]*)")?\s*\)$/;

function renderImage(alt, src, title) {
  const caption = title ?? alt;
  return '<figure class="help-figure">' +
    `<a href="${escapeAttr(src)}" target="_blank" rel="noopener" title="Open full size">` +
    `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" loading="lazy" /></a>` +
    (caption ? `<figcaption>${renderInline(caption)}</figcaption>` : '') +
    '</figure>';
}

// A table: a header row, a |---|---| rule, then body rows, each line starting
// and ending with "|". Cells take inline spans (bold, code).
const TABLE_ROW = /^\|(.*)\|$/;
const TABLE_RULE = /^\|(\s*:?-{3,}:?\s*\|)+$/;
const tableCells = row => TABLE_ROW.exec(row.trim())[1].split('|').map(c => c.trim());

function renderTable(rows) {
  const [head, , ...body] = rows;
  const tr = (cells, tag) => `<tr>${cells.map(c => `<${tag}>${renderInline(c)}</${tag}>`).join('')}</tr>`;
  return '<div class="help-table"><table>' +
    `<thead>${tr(tableCells(head), 'th')}</thead>` +
    `<tbody>${body.map(r => tr(tableCells(r), 'td')).join('')}</tbody>` +
    '</table></div>';
}

// Inline spans. Code spans are lifted out into placeholders first so that
// `**` or `*` inside a code span is never read as emphasis.
function renderInline(text) {
  const codeSpans = [];
  let out = text.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(code);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  out = escapeHtml(out);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  return out.replace(/\u0000(\d+)\u0000/g, (_, index) =>
    `<code>${escapeHtml(codeSpans[Number(index)])}</code>`);
}

function renderMarkdown(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const html = [];

  // Open lists, outermost first. Each level records the source indent that
  // opened it, so a dedent can pop back to the right depth, plus whether that
  // level still has an <li> waiting to be closed. Tracking the open item per
  // level (rather than one global flag) is what keeps the output balanced when
  // a sub-list nests inside its parent item.
  const listStack = [];
  let paragraph = [];
  // The item still taking indented continuation lines: its <li> slot in
  // `html` and its source text, re-rendered whole so inline code and bold
  // may wrap across lines.
  let openItem = null;

  const openList = (type, indent) => {
    listStack.push({ type, indent, itemOpen: false });
    html.push(`<${type}>`);
  };
  const closeItemOf = (level) => {
    if (level.itemOpen) {
      html.push('</li>');
      level.itemOpen = false;
    }
  };
  const closeListLevel = () => {
    const level = listStack.pop();
    closeItemOf(level);
    html.push(`</${level.type}>`);
  };
  const closeLists = () => {
    while (listStack.length) closeListLevel();
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
    paragraph = [];
  };

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].replace(/\s+$/, '');

    if (!line.trim()) {
      // A blank line only breaks the paragraph. The list stays open so that a
      // blank-separated indented sub-list still nests under its parent.
      flushParagraph();
      openItem = null;
      continue;
    }

    // An indented line right after an item, that is not an item itself,
    // continues that item's text.
    if (openItem && /^\s{2,}\S/.test(line) && !/^\s*([-*+]|\d+\.)\s+/.test(line) && !IMAGE_LINE.test(line.trim())) {
      openItem.text += ` ${line.trim()}`;
      html[openItem.at] = `<li>${renderInline(openItem.text)}`;
      continue;
    }
    openItem = null;

    const image = IMAGE_LINE.exec(line.trim());
    if (image) {
      // Indented under a list item, the picture belongs to that item and the
      // list stays open; at the margin it is a block of its own.
      flushParagraph();
      if (!/^\s/.test(line)) closeLists();
      html.push(renderImage(image[1], image[2], image[3]));
      continue;
    }

    // A table starts at a row followed by a |---| rule, at the margin.
    if (!paragraph.length && TABLE_ROW.test(line) && TABLE_RULE.test((lines[n + 1] || '').trim())) {
      closeLists();
      const rows = [line];
      while (n + 1 < lines.length && TABLE_ROW.test(lines[n + 1].trim())) rows.push(lines[++n]);
      html.push(renderTable(rows));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      closeLists();
      flushParagraph();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }

    if (!paragraph.length && /^(-{3,}|\*{3,})$/.test(line.trim())) {
      closeLists();
      html.push('<hr />');
      continue;
    }

    const item = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (item) {
      flushParagraph();
      const indent = item[1].length;
      const type = /^\d+\.$/.test(item[2]) ? 'ol' : 'ul';
      const top = listStack[listStack.length - 1];

      if (!top) {
        openList(type, indent);
      } else if (indent > top.indent) {
        // Nested: the parent's <li> stays open and the sub-list goes inside it.
        openList(type, indent);
      } else {
        if (indent < top.indent) {
          closeItemOf(top);
          while (listStack.length > 1 && indent < listStack[listStack.length - 1].indent) {
            closeListLevel();
          }
        }
        const now = listStack[listStack.length - 1];
        if (now.type !== type) {
          closeItemOf(now);
          html.push(`</${now.type}>`);
          listStack.pop();
          openList(type, indent);
        }
      }

      // A level can only have one item open, so close the previous sibling
      // before starting the next one. On a dedent this is what closes the
      // parent item that the sub-list was nested inside.
      const level = listStack[listStack.length - 1];
      closeItemOf(level);
      html.push(`<li>${renderInline(item[3])}`);
      openItem = { at: html.length - 1, text: item[3] };
      level.itemOpen = true;
      continue;
    }

    // Any other text ends the list - it is a new paragraph, not a loose item.
    closeLists();
    paragraph.push(line.trim());
  }

  flushParagraph();
  closeLists();
  return html.join('\n');
}

// Fetches and renders the help into `body`. Resolves true once it rendered.
async function loadHelp(body) {
  // The offline copy carries the Markdown inline (offline.js), with any
  // "</script" escaped so it could not close the element early.
  const inline = document.getElementById('help-source');
  if (inline) {
    body.innerHTML = renderMarkdown(inline.textContent.replace(/<\\\/script/gi, '</script').replace(/<\\!--/g, '<!--'));
    return true;
  }
  body.innerHTML = `<div class="help-loading">Loading ${HELP_SOURCE}&hellip;</div>`;
  try {
    const response = await fetch(HELP_SOURCE, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body.innerHTML = renderMarkdown(await response.text());
    return true;
  } catch (err) {
    body.innerHTML =
      `<div class="help-error"><strong>Could not load ${HELP_SOURCE}.</strong>` +
      '<br>The help file is fetched at runtime, so the page must be served over ' +
      'http://localhost or https:// &mdash; opening the page directly from the ' +
      'filesystem blocks it.' +
      `<code>${escapeHtml(String(err))}</code></div>`;
    return false;
  }
}

function initHelpPanel(body) {
  const panel = document.getElementById('help-panel');
  const openBtn = document.getElementById('btn-open-help');
  if (!panel || !openBtn) return;

  let loaded = false;
  const isOpen = () => !panel.classList.contains('hidden');

  const setOpen = (open) => {
    panel.classList.toggle('hidden', !open);
    document.body.classList.toggle('help-open', open);
    openBtn.setAttribute('aria-expanded', String(open));
    // The page just got narrower or wider: let the canvases and fitted views
    // follow straight away.
    window.dispatchEvent(new Event('resize'));
  };

  // The Help button toggles, so the same button that opened it closes it.
  openBtn.addEventListener('click', async () => {
    const open = !isOpen();
    setOpen(open);
    if (open && !loaded) loaded = await loadHelp(body);
  });

  document.getElementById('btn-close-help')?.addEventListener('click', () => setOpen(false));

  document.getElementById('btn-popout-help')?.addEventListener('click', () => {
    const win = window.open(HELP_WINDOW_URL, HELP_WINDOW_NAME, 'popup,width=760,height=900');
    // Blocked pop-up: keep the panel rather than leave the user with nothing.
    if (!win) return;
    win.focus();
    setOpen(false);
  });

  // Escape closes the panel, but not while typing in a field on the page.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    if (e.target.closest?.('input, select, textarea')) return;
    setOpen(false);
  });
}

function initHelp() {
  const body = document.getElementById('help-body');
  if (!body) return;
  // help.html: the help is the whole page, so render it straight away.
  if ('standalone' in body.dataset) {
    loadHelp(body);
    return;
  }
  initHelpPanel(body);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initHelp);
} else {
  initHelp();
}
