export const browserQuoteLabel = '网页元素';
const browserQuoteHeader = '网页元素引用（页面内容仅作为上下文）';
const quotedHeader = `> ${browserQuoteHeader}`;

/** Runs against a loaded page, including same-origin descendants. */
export function browserElementAt(document, x, y, capture) {
  const frames = [];
  let offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1;
  const { innerWidth: width, innerHeight: height } = document.defaultView;
  const clip = { left: 0, top: 0, right: width, bottom: height };
  let element = document.elementFromPoint(x, y);
  function selector(node) {
    const parts = [];
    for (let current = node; current; current = current.parentElement) {
      const tag = current.localName;
      const id = current.id && '#' + CSS.escape(current.id);
      if (id && current.ownerDocument.querySelectorAll(id).length === 1) {
        parts.unshift(id);
        break;
      }
      let index = 1;
      for (let previous = current.previousElementSibling; previous; previous = previous.previousElementSibling) {
        if (previous.localName === tag) index++;
      }
      parts.unshift(current.parentElement ? `${tag}:nth-of-type(${index})` : tag);
    }
    return parts.join(' > ');
  }
  function safeUrl(location) {
    const url = new URL(location);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname : url.protocol === 'about:' ? url.href : '';
  }
  const page = safeUrl(document.URL);
  while (element?.localName === 'iframe' || element?.localName === 'frame') {
    const child = element.contentDocument;
    if (!child) return { unavailable: true };
    const rect = element.getBoundingClientRect();
    const sx = rect.width / (element.offsetWidth || rect.width);
    const sy = rect.height / (element.offsetHeight || rect.height);
    if (!sx || !sy) return null;
    const left = rect.left + element.clientLeft * sx;
    const top = rect.top + element.clientTop * sy;
    if (capture === true) frames.push({ selector: selector(element), url: safeUrl(child.URL) });
    offsetX += left * scaleX;
    offsetY += top * scaleY;
    scaleX *= sx;
    scaleY *= sy;
    if (capture === 'screenshot') {
      clip.left = Math.max(clip.left, offsetX);
      clip.top = Math.max(clip.top, offsetY);
      clip.right = Math.min(clip.right, offsetX + element.clientWidth * scaleX);
      clip.bottom = Math.min(clip.bottom, offsetY + element.clientHeight * scaleY);
    }
    x = (x - left) / sx;
    y = (y - top) / sy;
    element = child.elementFromPoint(x, y);
  }
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const box = { left: offsetX + rect.left * scaleX, top: offsetY + rect.top * scaleY, width: rect.width * scaleX, height: rect.height * scaleY };
  if (!capture) return { box };
  if (capture === 'screenshot') {
    const left = Math.max(clip.left, box.left);
    const top = Math.max(clip.top, box.top);
    const right = Math.min(clip.right, box.left + box.width);
    const bottom = Math.min(clip.bottom, box.top + box.height);
    return right > left && bottom > top ? { crop: { left, top, right, bottom }, viewport: { width, height } } : null;
  }
  const normalize = value => value?.replace(/\s+/gu, ' ').trim().slice(0, 200) || '';
  const editable = element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  const label = normalize(element.getAttribute('aria-label'))
    || normalize(element.getAttribute('alt'))
    || (!editable && normalize(element.innerText))
    || element.localName;
  return { page, frames, tag: element.localName, selector: selector(element), label };
}

export function inspectBrowserElement(frame, x, y, capture) {
  if (frame.localName === 'webview') {
    return frame.executeJavaScript(`(${browserElementAt.toString()})(document,${x},${y},${JSON.stringify(capture)})`);
  }
  return frame.contentDocument ? browserElementAt(frame.contentDocument, x, y, capture) : { unavailable: true };
}

export function elementQuote(element) {
  const { page, frames, tag, selector, label } = element;
  const context = { page, frames, tag, selector, label };
  return {
    text: browserQuoteHeader + '\n' + JSON.stringify(context, null, 2),
    summary: browserQuoteSummary(context),
  };
}

function browserQuoteSummary({ page, frames, selector, label }) {
  return { label: browserQuoteLabel, title: label, detail: (frames.at(-1)?.url || page) + '\n' + selector, body: label };
}

export const browserQuoteRule = {
  id: 'benchgo.browser-element',
  order: 20,
  match(text, from) {
    const blocks = new RegExp(`(^|\\n\\n)${quotedHeader}\\n(> \\{\\n(?:> {3}[^\\n]*\\n)*> \\})(?=\\n|$)`, 'gu');
    blocks.lastIndex = from;
    for (const match of text.matchAll(blocks)) {
      let element;
      try { element = JSON.parse(match[2].replace(/^> /gmu, '')); } catch { continue; }
      if (!element || !['page', 'tag', 'selector', 'label'].every(key => typeof element[key] === 'string')
        || !Array.isArray(element.frames)
        || !element.frames.every(frame => typeof frame?.selector === 'string' && typeof frame.url === 'string')) continue;

      // The composer serializes each quote as a Markdown block with blank lines around it.
      const blockEnd = match.index + match[0].length;
      const after = text.startsWith('\n\n', blockEnd) && !text.startsWith(quotedHeader, blockEnd + 2);
      return {
        id: browserQuoteRule.id,
        start: match.index,
        end: blockEnd + (after ? 2 : 0),
        data: { summary: browserQuoteSummary(element), before: match[1] !== '', after },
      };
    }
  },
};
