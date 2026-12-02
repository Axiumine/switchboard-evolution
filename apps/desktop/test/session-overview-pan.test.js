const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The Session Overview's hand tool (public/session-overview-pan.js): a shield
// that takes the mouse while it is on, and a drag that scrolls the sessions and,
// past the edge, moves the cards area.

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');

function element() {
  const classes = new Set();
  const el = {
    className: '', title: '', innerHTML: '', dataset: {}, attributes: {}, listeners: {},
    children: [], parentNode: null, clientWidth: 1000, clientHeight: 600,
    style: { values: {}, setProperty(name, value) { this.values[name] = value; } },
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); },
    },
    setAttribute(name, value) { el.attributes[name] = value; },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    dispatch(type, event = {}) { for (const fn of el.listeners[type] || []) fn({ preventDefault() {}, ...event }); },
    appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
    remove() { el.parentNode.children = el.parentNode.children.filter(c => c !== el); el.parentNode = null; },
    setPointerCapture() {},
    contains: other => other === el,
    closest: () => null,
  };
  return el;
}

/** An element that scrolls from 0 to `maxX` across and 0 to `maxY` down, as the browser clamps it. */
function scroller(maxX, maxY) {
  let left = 0;
  let top = 0;
  // defineProperties, not Object.assign, which would copy the values and lose the clamp.
  return Object.defineProperties(element(), {
    scrollLeft: { get: () => left, set: value => { left = Math.min(maxX, Math.max(0, value)); } },
    scrollTop: { get: () => top, set: value => { top = Math.min(maxY, Math.max(0, value)); } },
  });
}

function harness({ maxX = 0, maxY = 0, carousel = null } = {}) {
  const header = element();
  const body = element();
  const cardsEl = scroller(maxX, maxY);
  const root = Object.assign(element(), {
    querySelector: selector => (selector === '.ov-header' ? header : body),
  });
  const context = vm.createContext({
    ovState: { root, cardsEl, maximized: null },
    document: {
      createElement: element,
      elementsFromPoint: () => (carousel ? [{ closest: () => carousel }] : []),
    },
  });
  vm.runInContext(read('session-overview-pan.js'), context);
  context.mountOverviewPan(root);
  const button = header.children[0];
  const shield = () => body.children[0];
  const drag = (dx, dy) => {
    shield().dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 500, clientY: 300 });
    shield().dispatch('pointermove', { pointerId: 1, clientX: 500 + dx, clientY: 300 + dy });
    shield().dispatch('pointerup', { pointerId: 1 });
  };
  const offsets = () => [cardsEl.style.values['--ov-pan-x'], cardsEl.style.values['--ov-pan-y']];
  return { context, root, body, cardsEl, button, shield, drag, offsets };
}

test('the button puts a shield over the body, and takes it off', () => {
  const { button, body, shield } = harness();
  assert.equal(body.children.length, 0);
  assert.equal(button.attributes['aria-pressed'], 'false');
  button.dispatch('click');
  assert.equal(shield().className, 'ov-pan-shield');
  assert.equal(button.attributes['aria-pressed'], 'true');
  assert.equal(button.classList.contains('active'), true);
  button.dispatch('click');
  assert.equal(body.children.length, 0);
  assert.equal(button.attributes['aria-pressed'], 'false');
});

test('a drag scrolls first, and moves the area with what is left', () => {
  const { button, cardsEl, drag, offsets } = harness({ maxX: 100, maxY: 100 });
  button.dispatch('click');
  // Up and left: the sessions follow the hand, so the page scrolls on.
  drag(-130, -40);
  assert.equal(cardsEl.scrollLeft, 100);
  assert.equal(cardsEl.scrollTop, 40);
  assert.deepEqual(offsets(), ['-30px', '0px']);
  assert.equal('panned' in cardsEl.dataset, true);
  // Back: the area comes home before the page scrolls.
  drag(50, 10);
  assert.equal(cardsEl.scrollLeft, 80);
  assert.equal(cardsEl.scrollTop, 30);
  assert.deepEqual(offsets(), ['0px', '0px']);
  assert.equal('panned' in cardsEl.dataset, false);
});

test('a page that does not scroll moves every way, and stays partly in view', () => {
  const { button, drag, offsets } = harness();
  button.dispatch('click');
  drag(200, -100);
  assert.deepEqual(offsets(), ['200px', '-100px']);
  drag(5000, -5000);
  assert.deepEqual(offsets(), ['920px', '-520px']);
});

test('the carousel under the pointer scrolls before the page', () => {
  const carousel = scroller(50, 0);
  const { button, cardsEl, drag, offsets } = harness({ maxX: 30, carousel });
  button.dispatch('click');
  drag(-90, 0);
  assert.equal(carousel.scrollLeft, 50);
  assert.equal(cardsEl.scrollLeft, 30);
  assert.deepEqual(offsets(), ['-10px', '0px']);
});

test('the wheel scrolls and never moves the area; Shift scrolls across', () => {
  const { button, cardsEl, shield, offsets } = harness({ maxX: 100, maxY: 100 });
  button.dispatch('click');
  shield().dispatch('wheel', { deltaX: 0, deltaY: 500, shiftKey: false });
  assert.equal(cardsEl.scrollTop, 100);
  shield().dispatch('wheel', { deltaX: 0, deltaY: 60, shiftKey: true });
  assert.equal(cardsEl.scrollLeft, 60);
  assert.deepEqual(offsets(), [undefined, undefined]);
});

test('the right button does not drag, and a maximized card stays put', () => {
  const { context, button, cardsEl, shield, drag, offsets } = harness({ maxX: 100 });
  button.dispatch('click');
  shield().dispatch('pointerdown', { button: 2, pointerId: 1, clientX: 0, clientY: 0 });
  shield().dispatch('pointermove', { pointerId: 1, clientX: -50, clientY: 0 });
  assert.equal(cardsEl.scrollLeft, 0);
  context.ovState.maximized = {};
  drag(-50, -50);
  assert.equal(cardsEl.scrollLeft, 0);
  assert.deepEqual(offsets(), [undefined, undefined]);
});

test('a double click puts the area back; turning the tool off leaves it there', () => {
  const { button, shield, drag, offsets } = harness();
  button.dispatch('click');
  drag(40, 40);
  button.dispatch('click');
  assert.deepEqual(offsets(), ['40px', '40px']);
  button.dispatch('click');
  shield().dispatch('dblclick');
  assert.deepEqual(offsets(), ['0px', '0px']);
});

test('closing the page takes the tool away and puts the area back', () => {
  const { context, root, button, body, drag, offsets } = harness();
  button.dispatch('click');
  drag(40, 40);
  context.unmountOverviewPan();
  assert.equal(body.children.length, 0);
  assert.equal(root.querySelector('.ov-header').children.length, 0);
  assert.deepEqual(offsets(), ['0px', '0px']);
});

test('the page loads the hand tool after the overview, which reaches it through guards', () => {
  const scripts = [...read('index.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map(match => match[1]);
  assert.ok(scripts.indexOf('session-overview-pan.js') > scripts.indexOf('session-overview.js'));
  const overview = read('session-overview.js');
  assert.match(overview, /!inProject && typeof mountOverviewPan === 'function'\) mountOverviewPan\(root\)/);
  assert.match(overview, /typeof unmountOverviewPan === 'function'\) unmountOverviewPan\(\)/);
  assert.equal(overview.match(/typeof resetOverviewPan === 'function'\) resetOverviewPan\(\)/g).length, 2);
});
