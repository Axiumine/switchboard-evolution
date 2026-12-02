// --- The Session Overview's hand tool ---
// A button at the right end of the page's header, on the Sessions tab. While it
// is on, a shield over the page's body takes the mouse: no click reaches a card,
// a terminal or a docked pane, the pointer is a hand, and a drag moves the
// sessions up, down, left and right. A drag scrolls what can scroll (the
// carousel under the pointer, then the page); past the edge it moves the whole
// cards area, so it works in Grid (fit) too. The wheel scrolls the same way,
// never past the edge. The button turns it off and the sessions stay where they
// are; a double click puts the cards area back. The keyboard is left alone: it
// stays with the terminal in focus, Esc included.
//
// session-overview.js reaches it through typeof guards: mountOverviewPan and
// unmountOverviewPan with the page, resetOverviewPan when the page's cards
// change as a whole (another page of cards, another layout).
//
// Depends on: ovState (session-overview.js).

const OV_PAN_MIN_VISIBLE = 80; // px of the cards area a drag always leaves in view
const OV_PAN_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>';

const ovPan = {
  button: null,
  body: null, // .ov-body while the page has the tool
  shield: null, // over the body while the tool is on
  x: 0, // how far the cards area is moved past the edge
  y: 0,
  drag: null, // { pointerId, x, y, carousel }
};

/**
 * One axis of a move of `delta` pixels (positive: the sessions go right, or
 * down). `offset` is how far the cards area is already moved past the edge; it
 * comes back first. Then the `scrollers` take the move in order, by their
 * `prop` (scrollLeft or scrollTop), and what none takes moves the area.
 * Returns the new offset.
 */
function overviewPanAxis(delta, offset, scrollers, prop) {
  if (offset * delta < 0) {
    const back = Math.sign(delta) * Math.min(Math.abs(offset), Math.abs(delta));
    offset += back;
    delta -= back;
  }
  let scrolled = false;
  for (const el of scrollers) {
    if (!delta) break;
    const before = el[prop];
    el[prop] = before - delta;
    const taken = before - el[prop];
    if (taken) scrolled = true;
    delta -= taken;
  }
  // A fraction left over by a rounded scroll position is no move past the edge.
  if (scrolled && Math.abs(delta) < 1) return offset;
  return offset + delta;
}

/** An offset that keeps part of an area `size` pixels long in view. */
function clampOverviewPan(offset, size) {
  const max = Math.max(0, size - OV_PAN_MIN_VISIBLE);
  return Math.min(max, Math.max(-max, offset));
}

function isOverviewPanOn() {
  return !!ovPan.shield;
}

/** mountSessionOverview's hook: the button at the end of the page's header. */
function mountOverviewPan(root) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ov-pan-btn';
  button.innerHTML = OV_PAN_ICON;
  button.addEventListener('click', () => setOverviewPan(!isOverviewPanOn()));
  root.querySelector('.ov-header').appendChild(button);
  ovPan.button = button;
  ovPan.body = root.querySelector('.ov-body');
  paintOverviewPanButton();
}

/** unmountSessionOverview's hook: the next page starts with the tool off. */
function unmountOverviewPan() {
  if (!ovPan.button) return;
  setOverviewPan(false);
  resetOverviewPan();
  ovPan.button.remove();
  ovPan.button = ovPan.body = null;
}

function paintOverviewPanButton() {
  const on = isOverviewPanOn();
  const title = on
    ? 'Hand tool on: drag to move the sessions, double click to put them back. Click to turn it off'
    : 'Move the sessions with the mouse (hand tool)';
  ovPan.button.title = title;
  ovPan.button.setAttribute('aria-label', 'Hand tool');
  ovPan.button.setAttribute('aria-pressed', String(on));
  ovPan.button.classList.toggle('active', on);
}

function setOverviewPan(on) {
  if (!ovPan.button || on === isOverviewPanOn()) return;
  if (on) {
    const shield = document.createElement('div');
    shield.className = 'ov-pan-shield';
    shield.addEventListener('pointerdown', onOverviewPanDown);
    shield.addEventListener('pointermove', onOverviewPanMove);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) shield.addEventListener(type, endOverviewPanDrag);
    shield.addEventListener('wheel', onOverviewPanWheel, { passive: false });
    shield.addEventListener('dblclick', () => resetOverviewPan());
    shield.addEventListener('contextmenu', e => e.preventDefault());
    ovPan.body.appendChild(shield);
    ovPan.shield = shield;
  } else {
    ovPan.drag = null;
    ovPan.shield.remove();
    ovPan.shield = null;
  }
  paintOverviewPanButton();
}

/** The carousel under the pointer, if any: it scrolls before the page does. */
function overviewCarouselAt(x, y) {
  for (const el of document.elementsFromPoint(x, y)) {
    const carousel = el.closest('.ov-group-cards');
    if (carousel) return carousel;
  }
  return null;
}

function onOverviewPanDown(e) {
  // The left button, or the middle one.
  if (e.button !== 0 && e.button !== 1) return;
  e.preventDefault();
  ovPan.drag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, carousel: overviewCarouselAt(e.clientX, e.clientY) };
  ovPan.shield.setPointerCapture(e.pointerId);
  ovPan.shield.classList.add('dragging');
}

function onOverviewPanMove(e) {
  const drag = ovPan.drag;
  if (!drag || e.pointerId !== drag.pointerId) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  drag.x = e.clientX;
  drag.y = e.clientY;
  const el = ovState.cardsEl;
  const scrollers = [drag.carousel, el].filter(Boolean);
  // A maximized card fills the area: there is nothing to move past the edge.
  if (ovState.maximized) return;
  ovPan.x = clampOverviewPan(overviewPanAxis(dx, ovPan.x, scrollers, 'scrollLeft'), el.clientWidth);
  ovPan.y = clampOverviewPan(overviewPanAxis(dy, ovPan.y, scrollers, 'scrollTop'), el.clientHeight);
  paintOverviewPan();
}

function endOverviewPanDrag() {
  ovPan.drag = null;
  ovPan.shield?.classList.remove('dragging');
}

/** The wheel scrolls (Shift: across), and never moves the area past the edge. */
function onOverviewPanWheel(e) {
  e.preventDefault();
  if (ovState.maximized) return;
  const across = e.shiftKey && !e.deltaX;
  const scrollers = [overviewCarouselAt(e.clientX, e.clientY), ovState.cardsEl].filter(Boolean);
  overviewPanAxis(-(across ? e.deltaY : e.deltaX), 0, scrollers, 'scrollLeft');
  if (!across) overviewPanAxis(-e.deltaY, 0, scrollers, 'scrollTop');
}

/** The cards area where the offsets say (session-overview.css, [data-panned]). */
function paintOverviewPan() {
  const el = ovState.cardsEl;
  if (!el) return;
  el.style.setProperty('--ov-pan-x', `${ovPan.x}px`);
  el.style.setProperty('--ov-pan-y', `${ovPan.y}px`);
  // An attribute, not a class: drawOverviewCards rewrites .ov-cards' classes.
  if (ovPan.x || ovPan.y) el.dataset.panned = '';
  else delete el.dataset.panned;
}

function resetOverviewPan() {
  ovPan.x = ovPan.y = 0;
  paintOverviewPan();
}
