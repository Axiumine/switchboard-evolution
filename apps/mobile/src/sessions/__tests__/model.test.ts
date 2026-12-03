import { expect, test } from '@jest/globals';
import { applyLiveEvent, canFork, cleanDisplayName, cliLabel, elapsedLabel, liveFromStates, noticesFrom, relativeTime, rowState, sessionState, sessionSubtitle, sessionTitle, shortProjectPath, type LiveState } from '../model';

const now = Date.parse('2026-11-01T15:00:00Z');
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60000).toISOString();

test('titles follow name, then AI title, then summary, cleaned like the desktop', () => {
  expect(sessionTitle({ sessionId: 'x', projectPath: '/', name: 'Mine', aiTitle: 'AI', summary: 'S' })).toBe('Mine');
  expect(sessionTitle({ sessionId: 'x', projectPath: '/', aiTitle: 'AI', summary: 'S' })).toBe('AI');
  expect(sessionTitle({ sessionId: 'x', projectPath: '/' })).toBe('New session');
  expect(sessionTitle({ sessionId: 'x', projectPath: '/', type: 'terminal' })).toBe('Terminal');
  expect(cleanDisplayName('Implement the following plan:  <command>Fix</command>   it')).toBe('Fix it');
  expect(shortProjectPath('/Users/alex/Code/switchboard')).toBe('Code/switchboard');
});

test('relative times read like the desktop', () => {
  expect(relativeTime(at(0), now)).toBe('just now');
  expect(relativeTime(at(5), now)).toBe('5m ago');
  expect(relativeTime(at(180), now)).toBe('3h ago');
  expect(relativeTime(at(60 * 24 * 2), now)).toBe('2d ago');
  expect(relativeTime(null, now)).toBe('');
});

test('events move a session between working, waiting and stopped', () => {
  let live: Record<string, LiveState> = {};
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true]);
  expect(sessionState(live.s1)).toBe('busy');
  live = applyLiveEvent(live, 'terminal-notification', ['s1', 'Claude needs your permission', 'attention']);
  expect(sessionState(live.s1)).toBe('attention');
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true]);
  expect(sessionState(live.s1)).toBe('busy');
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', false]);
  expect(sessionState(live.s1)).toBe('running');
  const same = applyLiveEvent(live, 'terminal-notification', ['s1', 'done', 'idle']);
  expect(same).toBe(live);
  live = applyLiveEvent(live, 'session-forked', ['s1', 's2']);
  expect(live.s1).toBeUndefined();
  expect(sessionState(live.s2)).toBe('running');
  live = applyLiveEvent(live, 'process-exited', ['s2', 0, 0, false]);
  expect(sessionState(live.s2)).toBe('idle');
});

test('the desktop\'s marks arrive as sets, whatever shape they come in', () => {
  const notices = noticesFrom({ ready: ['a', 'b'], attention: ['c'] });
  expect([...notices.ready]).toEqual(['a', 'b']);
  expect(notices.attention.has('c')).toBe(true);
  expect(noticesFrom(null).ready.size).toBe(0);
  expect(noticesFrom({ ready: 'a', attention: [1, 'd'] })).toEqual({ ready: new Set(), attention: new Set(['d']) });
});

test('a row shows needs-you, then working, then a subagent working, then unread, then running', () => {
  const idle: LiveState = { busy: false, attention: false, exited: false, starting: false };
  const notices = noticesFrom({ ready: ['done', 'busy', 'asked'], attention: ['asked-on-desktop'] });
  expect(rowState('done', undefined, notices)).toBe('unread');
  expect(rowState('done', idle, notices)).toBe('unread');
  expect(rowState('busy', { ...idle, busy: true }, notices)).toBe('busy');
  expect(rowState('asked', { ...idle, attention: true }, notices)).toBe('attention');
  // Needs-you outlives the process on the desktop until someone opens the session.
  expect(rowState('asked-on-desktop', undefined, notices)).toBe('attention');
  expect(rowState('other', idle, notices)).toBe('running');
  expect(rowState('other', undefined, notices)).toBe('idle');
  // A subagent at work: after working and needs-you, before unread, whatever it was doing.
  const sub: LiveState = { ...idle, subagents: true };
  expect(rowState('other', sub, notices)).toBe('subagent');
  expect(rowState('done', sub, notices)).toBe('subagent');
  expect(rowState('busy', { ...sub, busy: true }, notices)).toBe('busy');
  expect(rowState('asked', { ...sub, attention: true }, notices)).toBe('attention');
  expect(rowState('asked-on-desktop', sub, notices)).toBe('attention');
  // A process that exited has no subagents, whatever the flag says.
  expect(rowState('other', { ...sub, exited: true }, notices)).toBe('idle');
});

test('subagent events set and clear the flag, and leave the rest of the state alone', () => {
  let live: Record<string, LiveState> = {};
  // Unknown session told to stop: nothing to remember.
  expect(applyLiveEvent(live, 'cli-subagent-state', ['s1', false])).toBe(live);
  live = applyLiveEvent(live, 'cli-subagent-state', ['s1', true]);
  expect(live.s1.subagents).toBe(true);
  expect(sessionState(live.s1)).toBe('subagent');
  // Said twice: the same map, so nothing redraws.
  expect(applyLiveEvent(live, 'cli-subagent-state', ['s1', true])).toBe(live);
  // The main agent starting and stopping again does not touch the flag.
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true]);
  expect(sessionState(live.s1)).toBe('busy');
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', false]);
  expect(sessionState(live.s1)).toBe('subagent');
  // The session is re-keyed with its flag.
  live = applyLiveEvent(live, 'session-detected', ['s1', 's2']);
  expect(live.s1).toBeUndefined();
  expect(live.s2.subagents).toBe(true);
  live = applyLiveEvent(live, 'cli-subagent-state', ['s2', false]);
  expect(sessionState(live.s2)).toBe('running');
  live = applyLiveEvent(live, 'cli-subagent-state', ['s2', true]);
  live = applyLiveEvent(live, 'process-exited', ['s2', 0, 0, false]);
  expect(live.s2.subagents).toBe(false);
  expect(sessionState(live.s2)).toBe('idle');
  // A malformed event changes nothing.
  expect(applyLiveEvent(live, 'cli-subagent-state', [42, true])).toBe(live);
});

test('the snapshot carries subagents, and an older desktop that sends none reads as false', () => {
  const live = liveFromStates([
    { sessionId: 's1', busy: false, attention: false, exited: false, starting: false, subagents: true },
    { sessionId: 's2', busy: false, attention: false, exited: false, starting: false },
  ]);
  expect(live.s1.subagents).toBe(true);
  expect(sessionState(live.s1)).toBe('subagent');
  expect(live.s2.subagents).toBe(false);
  expect(sessionState(live.s2)).toBe('running');
});

test('the subtitle says a subagent is working', () => {
  expect(sessionSubtitle({ type: 'claude', projectPath: '/w/app' }, { state: 'subagent' })).toBe('Claude · app · a subagent is working');
});

test('a live session remembers since when it works, while it works', () => {
  let live: Record<string, LiveState> = {};
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true], 1_000);
  expect(live.s1.busySince).toBe(1_000);
  // Still working, or waiting for an answer in the middle: the same start.
  live = applyLiveEvent(live, 'terminal-notification', ['s1', 'Claude needs your permission', 'attention'], 4_000);
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true], 5_000);
  expect(live.s1.busySince).toBe(1_000);
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', false], 9_000);
  expect(live.s1.busySince).toBeUndefined();
  live = applyLiveEvent(live, 'cli-busy-state', ['s1', true], 12_000);
  expect(live.s1.busySince).toBe(12_000);
  live = applyLiveEvent(live, 'process-exited', ['s1', 0], 13_000);
  expect(live.s1.busySince).toBeUndefined();
});

test('a fresh read of the states keeps the start of work it already knew, and does not invent one', () => {
  const previous: Record<string, LiveState> = { s1: { busy: true, attention: false, exited: false, starting: false, busySince: 1_000 } };
  const live = liveFromStates([
    { sessionId: 's1', busy: true, attention: false, exited: false, starting: false },
    { sessionId: 's2', busy: true, attention: false, exited: false, starting: false },
    { sessionId: 's3', busy: false, attention: true, exited: false, starting: false },
  ], previous);
  expect(live.s1.busySince).toBe(1_000);
  expect(live.s2.busySince).toBeUndefined();
  expect(sessionState(live.s3)).toBe('attention');
});

test('how long a session works, short', () => {
  expect(elapsedLabel(0)).toBe('0s');
  expect(elapsedLabel(44_400)).toBe('44s');
  expect(elapsedLabel(185_000)).toBe('3m 5s');
  expect(elapsedLabel(3_900_000)).toBe('1h 5m');
  expect(elapsedLabel(-5)).toBe('0s');
});

test("a session's subtitle: the CLI, its track, its folder and what it does", () => {
  const session = { sessionId: 's1', projectPath: '/Users/me/code/harbor-app', runtime: 'claude' };
  expect(sessionSubtitle(session, { track: 'Build', state: 'busy', working: '44s' })).toBe('Claude · Build · harbor-app · working 44s');
  expect(sessionSubtitle(session, { state: 'busy' })).toBe('Claude · harbor-app · working');
  expect(sessionSubtitle({ ...session, runtime: 'codex' }, { state: 'attention' })).toBe('Codex · harbor-app · waiting for you');
  expect(sessionSubtitle(session, { state: 'idle' })).toBe('Claude · harbor-app · not running');
  expect(sessionSubtitle(session, { state: 'running' })).toBe('Claude · harbor-app');
});

test('every CLI the desktop runs has its name, OpenCode included', () => {
  expect(cliLabel({ runtime: 'claude' })).toBe('Claude');
  expect(cliLabel({ runtime: 'codex' })).toBe('Codex');
  expect(cliLabel({ runtime: 'opencode' })).toBe('OpenCode');
  expect(cliLabel({})).toBe('Claude');
  expect(cliLabel({ type: 'terminal', runtime: 'opencode' })).toBe('Terminal');
});

test('an OpenCode session cannot be forked yet, and neither can a terminal', () => {
  expect(canFork({ runtime: 'claude' })).toBe(true);
  expect(canFork({ runtime: 'codex' })).toBe(true);
  expect(canFork({})).toBe(true);
  expect(canFork({ runtime: 'opencode' })).toBe(false);
  expect(canFork({ type: 'terminal' })).toBe(false);
});
