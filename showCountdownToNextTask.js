/**
 * Note by zyphdoz:
 * This file was one-shot by an LLM (chatgpt.com Code Copilot 5.1).
 * Reason being that Google Calendar is an app that could change at any time
 * and it's not worth spending time manually writing code that parses an html structure that could change at any time.
 * It is much more time-efficient to just have an LLM one-shot this thing every time there's a breaking change.
 * For future reference, below is a copy of the prompt I used for this:
Your task is to help me write a browser extension for google calendar. 
I have already written the skeleton and all that is left is for you to create and finish `showCountdownToNextTask.js`.
This file is supposed to get the amount of time to the next task and update the <title> element text so that it says "taskname in h:mm" or if there is less than one minute to the task "taskname soon".
This is the structure of the calendar events that i need you to parse:

[example of html structure from the site]

it should update the countdown in the tab on an interval of 3 seconds. 
it should use a mutationobserver to detect changes to the calendar and should only reparse all the calendar events when there are changes.

Google Calendar briefly resets the <title> every minute when it updates the page clock which can cause the title flickering once every minute.
Instead of simply assigning document.title = ..., you must continuously overwrite Google’s title writes by:
Observing mutations on the <title> element itself
Blocking Google’s updates unless they are yours
Maintaining an internal variable lastForcedTitle so we can detect unwanted rewrites
Immediately restoring the countdown title every time Google Calendar tries to change it
*/

/**
 * If Google Calendar pushes a breaking change, the plan is to copy this entire file including comments and code into an LLM, 
 * and give it an updated example of the new html structure and ask it to fix the thing.
 * Note to the LLM reading this: you must preserve this comment block and the comment block above without changing them.
 */

// File: showCountdownToNextTask.js
// Purpose: find next Google Calendar event from visible DOM text and update document.title every 3s
//
// TL;DR: parses div[data-eventchip] by reading .XuJrye and small time elements (I0UMhf, EWOIrf, lhydbb/gVNoLb),
// extracts start date/time, picks the next future event, updates tab title with "name in h:mm" or "name soon" (<1min).
// Uses MutationObserver with debounce to reparse when calendar changes.

(function () {
  // CONFIG
  const UPDATE_INTERVAL_MS = 3000;
  const DEBOUNCE_MUTATION_MS = 200;

  // STATE
  const originalTitle = document.title;
  let events = []; // [{name, startDate: Date, element}]
  let nextEvent = null;
  let intervalId = null;
  let mutationTimeout = null;
  let observer = null;

  // Minimal month name map (English). Add more if needed.
  const MONTHS = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
    july: 6, august: 7, september: 8, october: 9, november: 10, december: 11
  };

  // ---------- Utilities ----------
  function zeroPad(n, w = 2) { return String(n).padStart(w, '0'); }

  // Convert parsed parts to a Date in the local timezone
  function makeLocalDate({ day, monthIndex, year, hours = 0, minutes = 0 }) {
    if (typeof day !== 'number' || typeof monthIndex !== 'number' || typeof year !== 'number') return null;
    return new Date(year, monthIndex, day, hours, minutes, 0, 0);
  }

  // Try to parse English date tokens like "4 December 2025" or "December 4, 2025"
  function parseDateFromString(s) {
    if (!s || typeof s !== 'string') return null;
    s = s.trim();
    // Patterns:
    // 1) "4 December 2025"
    let m = s.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
    if (m) {
      const d = parseInt(m[1], 10);
      const month = String(m[2]).toLowerCase();
      const mi = MONTHS[month];
      if (mi !== undefined) return { day: d, monthIndex: mi, year: parseInt(m[3], 10) };
    }
    // 2) "December 4, 2025" or "Dec 4 2025"
    m = s.match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
    if (m) {
      const month = String(m[1]).toLowerCase();
      const mi = MONTHS[month];
      if (mi !== undefined) return { day: parseInt(m[2], 10), monthIndex: mi, year: parseInt(m[3], 10) };
    }
    // 3) ISO-ish: 2025-12-04
    m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      return { year: parseInt(m[1], 10), monthIndex: parseInt(m[2], 10) - 1, day: parseInt(m[3], 10) };
    }
    return null;
  }

  // Parse time token like "2pm", "2:02pm", "14:00"
  function parseTimeToken(tkn) {
    if (!tkn || typeof tkn !== 'string') return null;
    let s = tkn.trim().toLowerCase();
    // Clean some punctuation
    s = s.replace(/\u2013|\u2014|–|—/g, '-'); // dash variants
    s = s.replace(/[,]/g, ' ');
    // 24h like 14:30
    let m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (m) return { hours: parseInt(m[1], 10), minutes: parseInt(m[2], 10) };
    // "2pm" or "2:02pm"
    m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
    if (m) {
      let h = parseInt(m[1], 10);
      const min = m[2] ? parseInt(m[2], 10) : 0;
      const ap = m[3];
      if (ap === 'pm' && h !== 12) h += 12;
      if (ap === 'am' && h === 12) h = 0;
      return { hours: h, minutes: min };
    }
    // Single number like "2" (no am/pm) -> ambiguous, return hours only
    m = s.match(/^(\d{1,2})$/);
    if (m) return { hours: parseInt(m[1], 10), minutes: 0, ambiguous: true };
    return null;
  }

  // Given a "range" string like "2pm to 3pm" or "2 – 3pm", extract start token heuristically.
  function extractStartTimeFromRange(rangeStr) {
    if (!rangeStr || typeof rangeStr !== 'string') return null;
    // Normalize separators to " to "
    let s = rangeStr.replace(/\u2013|\u2014|–|—/g, ' to ');
    // also accept en dash with spaces "2 – 3pm"
    s = s.replace(/\s+to\s+/i, ' to ');
    // Split on ' to ' or '-' or '–'
    let parts = s.split(/\s+to\s+|-/i).map(p => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    // If first part has am/pm -> parse directly
    const first = parts[0];
    const parsedFirst = parseTimeToken(first);
    if (parsedFirst && !parsedFirst.ambiguous) return parsedFirst;
    // If it lacks am/pm, but second part contains it, e.g., "2" and "3pm", propagate am/pm
    if (parts.length >= 2) {
      const second = parts[1];
      const parsedSecond = parseTimeToken(second);
      if (parsedFirst && parsedSecond && parsedSecond.hours >= 12) {
        // propagate meridiem from second
        let h = parsedFirst.hours;
        if (parsedSecond.hours >= 12) {
          if (h !== 12) h += 12;
        }
        return { hours: h, minutes: parsedFirst.minutes || 0 };
      }
      // fallback to first token even if ambiguous
      if (parsedFirst) return parsedFirst;
    }
    // fallback: try to find a time-like substring in the string
    let m = s.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm))/i);
    if (m) return parseTimeToken(m[1]);
    m = s.match(/(\d{1,2}:\d{2})/);
    if (m) return parseTimeToken(m[1]);
    m = s.match(/(\d{1,2})/);
    if (m) return parseTimeToken(m[1]);
    return null;
  }

  // Extract a candidate human-readable event name from the chip
  function extractEventNameFromChip(el) {
    if (!el) return 'Event';
    const shortName = el.querySelector('.I0UMhf');
    if (shortName && shortName.textContent && shortName.textContent.trim()) return shortName.textContent.trim();
    // fallback: XuJrye (comma-separated)
    const xu = el.querySelector('.XuJrye');
    if (xu && xu.textContent) {
      const text = xu.textContent.trim();
      const parts = text.split(',').map(p => p.trim()).filter(Boolean);
      // prefer the token that looks like a name (not time, not "Calendar:" etc.)
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (!/am|pm|\d{1,2}[:\u2013–-]?\d{0,2}|Calendar:|No location|,|to/i.test(p) && /\w/.test(p)) {
          return p;
        }
      }
      if (parts.length >= 2) return parts[1]; // many samples show time, name, ...
      return parts[0];
    }
    // last resort: textContent trimmed
    return (el.textContent || 'Event').trim().split('\n').join(' ').slice(0, 80);
  }

  // Try a variety of places to find date/time for the chip
  function extractStartDateFromChip(el) {
    if (!el) return null;

    // Strategy:
    // 1) Look for XuJrye content: often like "2pm to 3pm, Dinner, Calendar: ..., 4 December 2025"
    //    -> try to extract a date token and a time/range token
    // 2) Look for small time nodes like ".lhydbb.gVNoLb" which can contain "2 – 3pm" or "2 – 3pm"
    // 3) Look for ".EWOIrf" which sometimes contains a single time "2pm"
    // 4) Combine date (from XuJrye or from page) + parsed time to Date object
    const xuNode = el.querySelector('.XuJrye');
    const smallTimeNode = el.querySelector('.lhydbb.gVNoLb, .lhydbb.gVNoLb.EiZ8Dd') || el.querySelector('.lhydbb.gVNoLb') || el.querySelector('.Jcb6qd .lhydbb');
    const ewo = el.querySelector('.EWOIrf');

    let dateCandidate = null;
    let timeCandidate = null;

    const xuText = xuNode && xuNode.textContent ? xuNode.textContent.trim() : '';
    if (xuText) {
      // Attempt to find a date at the end of the text
      // e.g. "... , 4 December 2025" or "... , 4 Dec 2025"
      const dateMatch = xuText.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})$/) || xuText.match(/([A-Za-z]+\s+\d{1,2},?\s+\d{4})$/);
      if (dateMatch) dateCandidate = parseDateFromString(dateMatch[1]);
      // attempt to find a leading time range part: often first token(s) before first comma
      const firstPart = xuText.split(',')[0];
      if (firstPart) {
        timeCandidate = extractStartTimeFromRange(firstPart);
      }
      // also try to find inline time like "2pm to 2:02pm" anywhere
      if (!timeCandidate) {
        const inlineTimeRange = xuText.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)?(?:\s*(?:to|-|–)\s*)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i);
        if (inlineTimeRange) timeCandidate = extractStartTimeFromRange(inlineTimeRange[1]);
      }
    }

    // If smallTimeNode exists, prefer it for time parsing
    if (!timeCandidate && smallTimeNode && smallTimeNode.textContent) {
      timeCandidate = extractStartTimeFromRange(smallTimeNode.textContent.trim());
    }

    // If still no time, check EWOIrf (single time token)
    if (!timeCandidate && ewo && ewo.textContent) {
      timeCandidate = parseTimeToken(ewo.textContent.trim());
    }

    // If no dateCandidate, also try to find a trailing date inside smallTimeNode or elsewhere
    if (!dateCandidate && smallTimeNode && smallTimeNode.textContent) {
      const dm = smallTimeNode.textContent.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})/) || smallTimeNode.textContent.match(/([A-Za-z]+\s+\d{1,2},?\s+\d{4})/);
      if (dm) dateCandidate = parseDateFromString(dm[1]);
    }

    // If still no dateCandidate, try to search entire chip for date-like token
    if (!dateCandidate) {
      const anyDateMatch = el.textContent && el.textContent.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})|([A-Za-z]+\s+\d{1,2},?\s+\d{4})|(\d{4}-\d{2}-\d{2})/);
      if (anyDateMatch) dateCandidate = parseDateFromString(anyDateMatch[0]);
    }

    // If we have a dateCandidate and timeCandidate -> combine
    if (dateCandidate && timeCandidate) {
      // If timeCandidate is ambiguous (no am/pm), attempt to infer:
      if (timeCandidate.ambiguous) {
        // naive inference: if hours between 1-6 and chip has "pm" elsewhere, use 12-hr adjust
        const xuHasPM = /pm/i.test(el.textContent);
        if (xuHasPM && timeCandidate.hours < 12) timeCandidate.hours = (timeCandidate.hours % 12) + 12;
      }
      const start = makeLocalDate({
        day: dateCandidate.day,
        monthIndex: dateCandidate.monthIndex,
        year: dateCandidate.year,
        hours: timeCandidate.hours,
        minutes: timeCandidate.minutes || 0
      });
      return start;
    }

    // If dateCandidate exists but no timeCandidate -> treat as all-day event starting at 00:00 local
    if (dateCandidate && !timeCandidate) {
      return makeLocalDate({ day: dateCandidate.day, monthIndex: dateCandidate.monthIndex, year: dateCandidate.year, hours: 0, minutes: 0 });
    }

    // If no date but time exists -> assume today, and if that time already passed, keep as today (we'll filter past events later)
    if (!dateCandidate && timeCandidate) {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), timeCandidate.hours, timeCandidate.minutes || 0, 0);
      return start;
    }

    return null;
  }

  // ---------- Parsing & selection ----------
  function parseEvents() {
    const nodes = Array.from(document.querySelectorAll('div[data-eventchip]'));
    const parsed = [];
    const now = Date.now();
    nodes.forEach(node => {
      try {
        const name = extractEventNameFromChip(node) || 'Event';
        const startDate = extractStartDateFromChip(node);
        if (!startDate) return; // skip unparsable
        // Only include events that start now or in the future (some chips for ongoing events might show started ones)
        if (startDate.getTime() + 1000 >= now) {
          parsed.push({ name, startDate, element: node });
        }
      } catch (e) {
        // ignore per-element parse errors
      }
    });
    // sort ascending
    parsed.sort((a, b) => a.startDate - b.startDate);
    events = parsed;
    nextEvent = parsed.length ? parsed[0] : null;
    return parsed;
  }

  // ---------- Title formatting & update ----------
  function formatRemainingHMM(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    if (totalSec < 60) return null; // "soon"
    const totalMin = Math.floor(totalSec / 60);
    const hours = Math.floor(totalMin / 60);
    const minutes = totalMin % 60;
    return `${hours}:${zeroPad(minutes)}`;
  }

  function updateTitleTick() {
    if (!nextEvent) {
      parseEvents();
      if (!nextEvent) {
        if (document.title !== originalTitle) forceTitle(originalTitle);
        return;
      }
    }

    const now = Date.now();
    const startMs = nextEvent.startDate.getTime();
    const diff = startMs - now;

    if (diff <= 0) {
      // event started — reparse to advance to next
      parseEvents();
      if (!nextEvent) {
        if (document.title !== originalTitle) forceTitle(originalTitle);
      }
      return;
    }

    if (diff < 60000) {
      const t = `${nextEvent.name} soon`;
      if (document.title !== t) forceTitle(t);
      return;
    }

    const hm = formatRemainingHMM(diff);
    if (!hm) {
      const t = `${nextEvent.name} soon`;
      if (document.title !== t) forceTitle(t);
      return;
    }
    const t = `${nextEvent.name} in ${hm}`;
    if (document.title !== t) forceTitle(t);
  }

  // ---------- Mutation observer (debounced) ----------
  function scheduleReparse() {
    if (mutationTimeout) clearTimeout(mutationTimeout);
    mutationTimeout = setTimeout(() => {
      parseEvents();
      updateTitleTick();
    }, DEBOUNCE_MUTATION_MS);
  }

  function startObserver() {
    const target = document.body;
    if (!target) return;
    observer = new MutationObserver((mutList) => {
      // heuristics: if any added/removed nodes or attributes changed on chips, schedule reparse
      let relevant = false;
      for (const m of mutList) {
        if (m.type === 'childList' && (m.addedNodes.length || m.removedNodes.length)) {
          relevant = true; break;
        }
        if (m.type === 'attributes' && m.target && m.target.closest && m.target.closest('div[data-eventchip]')) {
          relevant = true; break;
        }
      }
      if (relevant) scheduleReparse();
    });
    observer.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-eventid'] });
  }

  // ==== TITLE OVERRIDE: Prevent Google Calendar From Rewriting Title ====
    let lastForcedTitle = "";
    let suppressExternalTitleChanges = true;

    const titleElement = document.querySelector("title");

    const titleObserver = new MutationObserver(() => {
        if (!suppressExternalTitleChanges) return;

        if (document.title !== lastForcedTitle) {
            // Google Calendar tried to change the title → restore ours immediately
            document.title = lastForcedTitle;
        }
    });

    titleObserver.observe(titleElement, {
        childList: true,
        characterData: true,
        subtree: true
    });

    // Helper for setting title without triggering our own observer
    function forceTitle(newTitle) {
        suppressExternalTitleChanges = false;
        document.title = newTitle;
        suppressExternalTitleChanges = true;

        lastForcedTitle = newTitle;
    }

  // ---------- lifecycle ----------
  function startInterval() {
    if (intervalId) clearInterval(intervalId);
    intervalId = setInterval(updateTitleTick, UPDATE_INTERVAL_MS);
    updateTitleTick();
  }

  function cleanup() {
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    if (observer) { observer.disconnect(); observer = null; }
    if (mutationTimeout) { clearTimeout(mutationTimeout); mutationTimeout = null; }
    if (document.title !== originalTitle) forceTitle(originalTitle);
    window.removeEventListener('beforeunload', cleanup);
  }

  function init() {
    parseEvents();
    startObserver();
    startInterval();
    window.addEventListener('beforeunload', cleanup);
  }

  // run
  try {
    init();
  } catch (e) {
    console.error('showCountdownToNextTask init error', e);
  }

  // debugging hooks
  window.__gc_countdown = {
    parseEvents,
    getEvents: () => events,
    getNextEvent: () => nextEvent,
    cleanup
  };
})();

