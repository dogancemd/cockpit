const URL_REGEX = /https?:\/\/[^\s<>"'`\u0000-\u001f\u007f]+/gi;
const TRAILING_PUNCT = /[.,;:!?'"`]+$/;
const OPEN_TO_CLOSE = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["<", ">"],
]);
const CLOSE_TO_OPEN = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
  [">", "<"],
]);

/**
 * Trim trailing sentence punctuation and unmatched closing brackets from a matched URL,
 * while preserving balanced pairs such as https://en.wikipedia.org/wiki/Foo_(bar).
 */
export function trimUrlMatch(raw) {
  let end = raw.length;
  while (end > 0) {
    const slice = raw.slice(0, end);
    if (TRAILING_PUNCT.test(slice)) {
      end -= 1;
      continue;
    }
    const lastChar = slice[slice.length - 1];
    const openChar = CLOSE_TO_OPEN.get(lastChar);
    if (openChar) {
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < slice.length; i++) {
        if (slice[i] === openChar) opens++;
        else if (slice[i] === lastChar) closes++;
      }
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

/**
 * Find a valid http(s) URL at the given character offset within `text`.
 * Returns `{ url, start, end }` or `null`.
 */
export function findUrlAtOffset(text, offset) {
  if (!text || offset < 0 || offset >= text.length) return null;
  URL_REGEX.lastIndex = 0;
  let match;
  while ((match = URL_REGEX.exec(text)) !== null) {
    const cleaned = trimUrlMatch(match[0]);
    if (!cleaned) continue;
    const start = match.index;
    const end = start + cleaned.length;
    if (offset >= start && offset < end) {
      try {
        const parsed = new URL(cleaned);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return { url: parsed.href, start, end };
        }
      } catch {
        // Ignore malformed URLs.
      }
    }
  }
  return null;
}

function getRowCharOffsetAtPoint(rowEl, clientX, clientY) {
  const doc = rowEl.ownerDocument;
  let node = null;
  let nodeOffset = 0;

  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos && pos.offsetNode && rowEl.contains(pos.offsetNode)) {
      node = pos.offsetNode;
      nodeOffset = pos.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range && range.startContainer && rowEl.contains(range.startContainer)) {
      node = range.startContainer;
      nodeOffset = range.startOffset;
    }
  }

  if (!node) return -1;

  // Map (node, nodeOffset) to character offset within rowEl.textContent.
  const walker = doc.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
  let total = 0;
  let current = walker.nextNode();
  while (current) {
    if (current === node) {
      const len = current.textContent?.length ?? 0;
      const clamped = Math.min(nodeOffset, Math.max(0, len - 1));
      return total + clamped;
    }
    total += current.textContent?.length ?? 0;
    current = walker.nextNode();
  }

  // If caret landed on an element node rather than a text node, check its child.
  if (node.nodeType === Node.ELEMENT_NODE) {
    const child = node.childNodes[nodeOffset] || node.childNodes[nodeOffset - 1];
    if (child) {
      const walker2 = doc.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
      let t2 = 0;
      let cur2 = walker2.nextNode();
      while (cur2) {
        if (cur2 === child || child.contains(cur2)) {
          return t2;
        }
        t2 += cur2.textContent?.length ?? 0;
        cur2 = walker2.nextNode();
      }
    }
  }

  return -1;
}

function createRangeForRowSlice(rowEl, start, end) {
  if (end <= start) return null;
  const doc = rowEl.ownerDocument;
  const walker = doc.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
  let total = 0;
  let startNode = null;
  let startOff = 0;
  let endNode = null;
  let endOff = 0;

  let current = walker.nextNode();
  while (current) {
    const len = current.textContent?.length ?? 0;
    const nextTotal = total + len;
    if (!startNode && start >= total && start < nextTotal) {
      startNode = current;
      startOff = start - total;
    }
    if (end > total && end <= nextTotal) {
      endNode = current;
      endOff = end - total;
      break;
    }
    total = nextTotal;
    current = walker.nextNode();
  }

  if (!startNode || !endNode) return null;
  const range = doc.createRange();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  return range;
}

function getAdjacentRow(rowEl, direction) {
  let sibling = direction < 0 ? rowEl.previousElementSibling : rowEl.nextElementSibling;
  while (sibling) {
    if (sibling.classList.contains("term-row")) return sibling;
    sibling = direction < 0 ? sibling.previousElementSibling : sibling.nextElementSibling;
  }
  return null;
}

function rowEndsWithoutSpace(text) {
  return text.length > 0 && !/\s$/.test(text);
}

function rowStartsWithoutSpace(text) {
  return text.length > 0 && !/^\s/.test(text);
}

/**
 * Detect either an OSC 8 `.term-link` or a plain-text http(s) URL under (clientX, clientY),
 * including URLs that soft-wrap across adjacent `.term-row` elements.
 */
export function hitTestTerminalLink(paneEl, target, clientX, clientY) {
  if (!(target instanceof Element) || !paneEl.contains(target)) return null;

  // 1. Check explicit OSC 8 hyperlink first.
  const anchor = target.closest("a.term-link");
  if (anchor && paneEl.contains(anchor)) {
    const href = anchor.getAttribute("href");
    if (href) {
      try {
        const parsed = new URL(href, window.location.href);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return {
            url: parsed.href,
            kind: "osc8",
            anchor,
            rects: Array.from(anchor.getClientRects()),
          };
        }
      } catch {
        // Ignore invalid href.
      }
    }
  }

  // 2. Check plain-text URL in the hovered `.term-row` (and soft-wrapped neighbors).
  const rowEl = target.closest(".term-row");
  if (!rowEl || !paneEl.contains(rowEl)) return null;

  const rowOffset = getRowCharOffsetAtPoint(rowEl, clientX, clientY);
  if (rowOffset < 0) return null;

  // Collect contiguous wrapped rows around `rowEl` (up to 4 rows in each direction).
  const rows = [rowEl];
  let prev = rowEl;
  for (let i = 0; i < 4; i++) {
    const candidate = getAdjacentRow(prev, -1);
    if (!candidate) break;
    const prevText = candidate.textContent || "";
    const curText = prev.textContent || "";
    if (!rowEndsWithoutSpace(prevText) || !rowStartsWithoutSpace(curText)) break;
    rows.unshift(candidate);
    prev = candidate;
  }

  let next = rowEl;
  for (let i = 0; i < 4; i++) {
    const candidate = getAdjacentRow(next, 1);
    if (!candidate) break;
    const curText = next.textContent || "";
    const nextText = candidate.textContent || "";
    if (!rowEndsWithoutSpace(curText) || !rowStartsWithoutSpace(nextText)) break;
    rows.push(candidate);
    next = candidate;
  }

  let combinedText = "";
  let targetBaseOffset = 0;
  const rowRanges = [];
  for (const r of rows) {
    const text = r.textContent || "";
    const start = combinedText.length;
    if (r === rowEl) {
      targetBaseOffset = start;
    }
    combinedText += text;
    rowRanges.push({ el: r, start, end: combinedText.length });
  }

  const found = findUrlAtOffset(combinedText, targetBaseOffset + rowOffset);
  if (!found) return null;

  const rects = [];
  for (const seg of rowRanges) {
    const overlapStart = Math.max(found.start, seg.start);
    const overlapEnd = Math.min(found.end, seg.end);
    if (overlapEnd <= overlapStart) continue;
    const range = createRangeForRowSlice(seg.el, overlapStart - seg.start, overlapEnd - seg.start);
    if (!range) continue;
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0) {
        rects.push(rect);
      }
    }
  }

  // Verify the pointer is actually over one of the URL's visual rects (not empty space to the right).
  const isOverRect = rects.some(
    (r) => clientX >= r.left - 2 && clientX <= r.right + 2 && clientY >= r.top - 2 && clientY <= r.bottom + 2
  );
  if (!isOverRect) return null;

  return {
    url: found.url,
    kind: "text",
    anchor: null,
    rects,
  };
}

export function openExternalUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    window.open(parsed.href, "_blank", "noopener,noreferrer");
    return true;
  } catch {
    return false;
  }
}

/**
 * Attach hover underline highlight, tooltip, and click-to-open link behavior to a terminal pane.
 */
export function attachTerminalLinks(paneEl, getTerm, { isMac = false } = {}) {
  const overlayEl = document.createElement("div");
  overlayEl.className = "term-link-overlay";
  overlayEl.setAttribute("aria-hidden", "true");
  paneEl.appendChild(overlayEl);

  let hoveredLink = null;
  let pointerDownPos = null;

  function clearHover() {
    if (!hoveredLink) return;
    hoveredLink = null;
    paneEl.classList.remove("term-link-hover");
    overlayEl.replaceChildren();
  }

  function renderHover(hit, requiresModifier) {
    hoveredLink = hit;
    paneEl.classList.add("term-link-hover");
    overlayEl.replaceChildren();

    const paneRect = paneEl.getBoundingClientRect();
    const scrollLeft = paneEl.scrollLeft;
    const scrollTop = paneEl.scrollTop;

    for (const rect of hit.rects) {
      const bar = document.createElement("div");
      bar.className = "term-link-underline";
      bar.style.left = `${rect.left - paneRect.left + scrollLeft}px`;
      bar.style.top = `${rect.bottom - paneRect.top + scrollTop - 2}px`;
      bar.style.width = `${rect.width}px`;
      overlayEl.appendChild(bar);
    }

    const firstRect = hit.rects[0];
    if (firstRect) {
      const tip = document.createElement("div");
      tip.className = "term-link-tooltip";
      const hint = requiresModifier ? (isMac ? "Cmd+Click" : "Ctrl+Click") : "Click";
      tip.textContent = `${hint} to open: ${hit.url}`;
      const left = Math.max(8, Math.min(firstRect.left - paneRect.left + scrollLeft, paneEl.clientWidth - 260));
      const preferTop = firstRect.top - paneRect.top + scrollTop - 28;
      const top = preferTop >= scrollTop + 6 ? preferTop : firstRect.bottom - paneRect.top + scrollTop + 6;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      overlayEl.appendChild(tip);
    }
  }

  function isModifierPressed(event) {
    return isMac ? event.metaKey : event.ctrlKey;
  }

  function isMouseTrackingActive() {
    return Boolean(getTerm()?.bridge?.mouseTracking?.());
  }

  paneEl.addEventListener("mousemove", (event) => {
    if (event.buttons !== 0) {
      clearHover();
      return;
    }
    const hit = hitTestTerminalLink(paneEl, event.target, event.clientX, event.clientY);
    if (!hit) {
      clearHover();
      return;
    }
    const tracking = isMouseTrackingActive();
    if (tracking && !isModifierPressed(event)) {
      clearHover();
      return;
    }
    if (hoveredLink?.url === hit.url && hoveredLink?.rects.length === hit.rects.length) {
      return;
    }
    renderHover(hit, tracking);
  });

  paneEl.addEventListener("mouseleave", () => clearHover());
  paneEl.addEventListener("scroll", () => clearHover(), { passive: true });

  paneEl.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    pointerDownPos = { x: event.clientX, y: event.clientY };
  });

  // Capture phase so plain-click on OSC 8 links works before @wterm/dom prevents default.
  paneEl.addEventListener(
    "click",
    (event) => {
      if (event.button !== 0 || event.detail > 1) return;

      // Do not trigger if the user dragged to select text.
      if (pointerDownPos) {
        const dx = Math.abs(event.clientX - pointerDownPos.x);
        const dy = Math.abs(event.clientY - pointerDownPos.y);
        pointerDownPos = null;
        if (dx > 4 || dy > 4) return;
      }

      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) {
        return;
      }

      const tracking = isMouseTrackingActive();
      if (tracking && !isModifierPressed(event)) {
        return;
      }

      const hit = hitTestTerminalLink(paneEl, event.target, event.clientX, event.clientY);
      if (!hit) return;

      event.preventDefault();
      event.stopPropagation();
      openExternalUrl(hit.url);
    },
    true
  );

  return { clearHover };
}
