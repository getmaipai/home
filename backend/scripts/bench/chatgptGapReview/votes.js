/* Vote logic for the blind review page. Plain script: the page loads it
 * with a script tag (global GapVotes), the test loads it with require. */
(function (root) {
  "use strict";

  var TAGS = ["clearer", "shorter", "more correct", "better formatting", "safer", "funnier", "other"];
  var TAG_KEYS = { "4": 0, "5": 1, "6": 2, "7": 3, "8": 4, "9": 5, "0": 6 };

  function other(label) { return label === "A" ? "B" : "A"; }

  function emptyState() { return { order: {}, votes: {}, tags: {}, other: {}, history: [] }; }

  /* Which original label (A or B) is shown on the left. Drawn once per pair
   * id with rng (default Math.random), then stored so a reload keeps it. */
  function leftFor(state, id, rng) {
    var have = state.order[id];
    if (have === "A" || have === "B") return have;
    var draw = (rng || Math.random)();
    state.order[id] = draw < 0.5 ? "A" : "B";
    return state.order[id];
  }

  /* side: "left", "right" or "tie". Returns the choice in original labels. */
  function choiceFor(left, side) {
    if (side === "tie") return "tie";
    if (side === "left") return left;
    if (side === "right") return other(left);
    throw new Error("Unknown side " + side + ". Use left, right or tie.");
  }

  /* What the answer that was NOT picked did better (same tag list). Applies to the pair like tags do. */
  function toggleOther(state, id, tag) {
    if (TAGS.indexOf(tag) < 0) throw new Error("Unknown tag " + tag + ". Use one of: " + TAGS.join(", ") + ".");
    if (!state.other) state.other = {};
    var list = (state.other[id] || []).slice();
    var at = list.indexOf(tag);
    if (at >= 0) list.splice(at, 1); else list.push(tag);
    list.sort(function (a, b) { return TAGS.indexOf(a) - TAGS.indexOf(b); });
    state.other[id] = list;
    if (state.votes[id]) state.votes[id].other = list.slice();
    return list;
  }

  function toggleTag(state, id, tag) {
    if (TAGS.indexOf(tag) < 0) throw new Error("Unknown tag " + tag + ". Use one of: " + TAGS.join(", ") + ".");
    var list = (state.tags[id] || []).slice();
    var at = list.indexOf(tag);
    if (at >= 0) list.splice(at, 1); else list.push(tag);
    list.sort(function (a, b) { return TAGS.indexOf(a) - TAGS.indexOf(b); });
    state.tags[id] = list;
    if (state.votes[id]) state.votes[id].tags = list.slice();
    return list;
  }

  /* Records (or replaces) the vote for a pair. ms is the time spent on it. */
  function castVote(state, id, side, ms, now, rng) {
    var left = leftFor(state, id, rng);
    var prev = state.votes[id] || null;
    state.history.push({ id: id, prev: prev });
    state.votes[id] = {
      id: id,
      choice: choiceFor(left, side),
      left: left,
      tags: (state.tags[id] || []).slice(),
      other: (state.other[id] || []).slice(),
      ms: Math.max(0, Math.round(ms)),
      ts: now === undefined ? Date.now() : now
    };
    return state.votes[id];
  }

  /* Removes the last vote (restoring a vote it replaced). Returns its pair id or null. */
  function undo(state) {
    var step = state.history.pop();
    if (!step) return null;
    if (step.prev) {
      state.votes[step.id] = step.prev;
      state.tags[step.id] = step.prev.tags.slice();
    } else {
      delete state.votes[step.id];
    }
    return step.id;
  }

  /* One JSON object per line, ordered by ts, fields in a fixed order. */
  function toJsonl(state) {
    var list = Object.keys(state.votes).map(function (k) { return state.votes[k]; });
    list.sort(function (a, b) { return a.ts - b.ts; });
    return list.map(function (v) {
      return JSON.stringify({ id: v.id, choice: v.choice, left: v.left, tags: v.tags, other: v.other || [], ms: v.ms, ts: v.ts });
    }).join("\n") + (list.length ? "\n" : "");
  }

  /* How often the planted clear wins were picked. A tie counts as a miss. */
  function plantedAccuracy(pairs, state) {
    var planted = 0, answered = 0, correct = 0;
    pairs.forEach(function (p) {
      if (!p.planted) return;
      planted++;
      var v = state.votes[p.id];
      if (!v) return;
      answered++;
      if (v.choice === p.truth) correct++;
    });
    return { planted: planted, answered: answered, correct: correct };
  }

  function progress(pairs, state) {
    var done = pairs.filter(function (p) { return !!state.votes[p.id]; }).length;
    return { done: done, total: pairs.length };
  }

  function serialize(state) { return JSON.stringify(state); }

  function restore(text) {
    var s = emptyState();
    try {
      var raw = JSON.parse(text || "null");
      if (raw && typeof raw === "object") {
        s.order = raw.order || {};
        s.votes = raw.votes || {};
        s.tags = raw.tags || {};
        s.other = raw.other || {};
        s.history = Array.isArray(raw.history) ? raw.history : [];
      }
    } catch (e) { /* a bad stored value starts a clean state */ }
    return s;
  }

  var api = {
    TAGS: TAGS, TAG_KEYS: TAG_KEYS, other: other, emptyState: emptyState, leftFor: leftFor,
    choiceFor: choiceFor, toggleTag: toggleTag, toggleOther: toggleOther, castVote: castVote, undo: undo, toJsonl: toJsonl,
    plantedAccuracy: plantedAccuracy, progress: progress, serialize: serialize, restore: restore
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GapVotes = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
