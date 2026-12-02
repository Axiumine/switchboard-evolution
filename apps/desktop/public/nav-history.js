// nav-history.js — the screens the main area showed, newest last, for the
// mouse's back button (nav-back.js draws them again).
//
// Each entry is { key, ... }: `key` names the screen (the same screen has the
// same key), the rest is whatever nav-back.js needs to bring it back. The last
// entry is the screen on show. `depth` is how many screens the back button can
// go back, so at most depth + 1 entries are kept; 0 turns the history off.
//
// No DOM, no Node: a classic script in the renderer and a module for the tests.
(function (root) {
  const DEFAULT_DEPTH = 20;
  const MAX_DEPTH = 200;

  /** A depth from a setting: a whole number from 0 to MAX_DEPTH, else `fallback`. */
  function normalizeDepth(value, fallback = DEFAULT_DEPTH) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(MAX_DEPTH, Math.max(0, Math.floor(value)));
  }

  function createNavHistory({ depth = DEFAULT_DEPTH } = {}) {
    let limit = normalizeDepth(depth);
    let entries = [];
    let going = false;

    function trim() {
      if (entries.length > limit + 1) entries = entries.slice(entries.length - (limit + 1));
    }

    return {
      get depth() { return limit; },
      get size() { return entries.length; },
      get going() { return going; },

      setDepth(value) {
        limit = normalizeDepth(value, limit);
        if (limit === 0) entries = [];
        else trim();
      },

      /**
       * The screen now on show. The same screen as the last one only refreshes
       * it. Nothing is recorded while `back` brings a screen back, or when the
       * history is off. Returns true when the entry was added.
       */
      record(entry) {
        if (!entry || typeof entry.key !== 'string' || limit === 0 || going) return false;
        const top = entries[entries.length - 1];
        if (top && top.key === entry.key) {
          entries[entries.length - 1] = entry;
          return false;
        }
        entries.push(entry);
        trim();
        return true;
      },

      /** After a screen was brought back: what is really on show now takes the place of its entry. */
      settle(entry) {
        if (!entry || typeof entry.key !== 'string' || limit === 0 || !entries.length) return;
        entries[entries.length - 1] = entry;
      },

      canBack() { return limit > 0 && entries.length > 1; },

      /**
       * One screen back. `restore(entry)` brings the screen back and answers
       * whether it could (a project or session that is gone cannot). A screen
       * that cannot come back is skipped for the one before it. Resolves with
       * the entry on show, or null when there is nowhere to go.
       */
      async back(restore) {
        if (going || !this.canBack()) return null;
        going = true;
        try {
          while (entries.length > 1) {
            entries.pop();
            const target = entries[entries.length - 1];
            let done = false;
            try { done = (await restore(target)) !== false; } catch { done = false; }
            if (done) return target;
          }
          return null;
        } finally {
          going = false;
        }
      },

      clear() { entries = []; },
      snapshot() { return entries.slice(); },
    };
  }

  const api = { DEFAULT_DEPTH, MAX_DEPTH, normalizeDepth, createNavHistory };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NavHistory = api;
})(typeof window !== 'undefined' ? window : globalThis);
