const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// One DOM-free check for metadata, offline state, and reconnect controls.
test("listener page handles live metadata and playback failures", async () => {
  const nodes = new Map();
  const document = {
    createElement(tagName) {
      return {
        tagName, children: [],
        append(...children) { this.children.push(...children); },
      };
    },
    querySelector(selector) {
      if (!nodes.has(selector)) {
        const classes = new Set();
        nodes.set(selector, {
          textContent: "", handlers: {},
          children: [],
          replaceChildren(...children) { this.children = children; },
          addEventListener(name, handler) { this.handlers[name] = handler; },
          classList: {
            add(name) { classes.add(name); },
            remove(name) { classes.delete(name); },
            toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
            contains(name) { return classes.has(name); },
          },
        });
      }
      return nodes.get(selector);
    },
  };
  const audio = document.querySelector("#audio");
  audio.paused = true;
  audio.error = null;
  audio.volume = 1;
  audio.muted = false;
  audio.play = async () => {
    audio.error = null;
    audio.paused = false;
    audio.handlers.play();
    audio.handlers.playing();
  };
  // load() can cancel the browser's queued pause event.
  audio.pause = () => { audio.paused = true; };
  audio.load = () => {};
  let source = { listenurl: "http://icecast:8000/radio.mp3", server_name: "Test Station", title: "<b>Song</b>", artist: "Artist", listeners: 3 };
  const sharedTracks = [["<i>Earlier song</i>", "Earlier Artist"]];
  let history = { current: true, tracks: [["<b>Song</b>", "Artist"], ...sharedTracks] };
  const signalEvents = [];
  const radioSignal = {
    prepare(media) { assert.equal(media, audio); signalEvents.push("prepare"); },
    start() { signalEvents.push("start"); },
    stop() { signalEvents.push("stop"); },
  };
  let poll;
  let pollDelay;
  const context = vm.createContext({
    document, URL, AbortSignal, radioSignal,
    fetch: async (url) => url === "/history.json"
      ? { ok: history !== undefined, json: async () => history }
      : { ok: true, json: async () => ({ icestats: { source } }) },
    setTimeout: (handler, delay) => { poll = handler; pollDelay = delay; },
  });
  vm.runInContext(fs.readFileSync(`${__dirname}/../web/app.js`, "utf8"), context);
  await new Promise(setImmediate);
  const text = (selector) => document.querySelector(selector).textContent;
  assert.equal(text("#station-name"), "Test Station");
  assert.equal(text("#track-title"), "<b>Song</b>");
  assert.equal(text("#listeners"), "Live listeners: 3");
  assert.equal(text("#broadcast-status"), "On air");
  assert.equal(pollDelay, 15000);
  assert.equal(document.querySelector("#play-button").hidden, false);
  assert.equal(document.querySelector("#player-controls").hidden, false);
  assert.equal(audio.hidden, true);
  const recent = document.querySelector("#recent-tracks");
  assert.equal(document.querySelector("#recent-empty").hidden, true);
  assert.deepEqual(recent.children.map(({ children }) => children.map(({ textContent }) => textContent)), [["<i>Earlier song</i>", "Earlier Artist"]]);

  const volume = document.querySelector("#volume");
  assert.equal(volume.value, 100);
  volume.value = 35;
  volume.handlers.input();
  assert.equal(audio.volume, .35);
  const mute = document.querySelector("#mute-button");
  mute.handlers.click();
  assert.equal(audio.muted, true);
  audio.handlers.volumechange();
  assert.equal(mute.textContent, "Unmute");
  volume.value = 70;
  volume.handlers.input();
  assert.equal(audio.volume, .7);
  assert.equal(audio.muted, false);

  source = { ...source, title: "Test Station", artist: "" };
  history = { ...history, current: false };
  await poll();
  assert.equal(text("#track-title"), "Test Station");
  assert.equal(text("#track-detail"), "");
  assert.equal(recent.children[0].children[0].textContent, "<b>Song</b>");
  source = { ...source, title: "Back to music", artist: "Artist" };
  history = { current: true, tracks: [["Back to music", "Artist"], ...history.tracks] };
  await poll();
  assert.equal(text("#track-title"), "Back to music");
  assert.equal(text("#track-detail"), "Artist");
  assert.equal(recent.children[0].children[0].textContent, "<b>Song</b>");

  const click = document.querySelector("#play-button").handlers.click;
  await click();
  assert.equal(audio.src, "/radio.mp3");
  assert.deepEqual(signalEvents, ["prepare", "start"]);
  assert.equal(text("#play-label"), "Pause radio");
  assert.equal(text("#player-message"), "");
  audio.handlers.waiting();
  assert.equal(text("#player-message"), "Buffering…");
  assert.equal(signalEvents.at(-1), "stop");
  await click();
  assert.equal(audio.paused, true);
  assert.equal(text("#play-label"), "Listen live");
  assert.equal(text("#player-message"), "");

  audio.error = new Error("Connection lost");
  audio.paused = false;
  audio.handlers.error();
  assert.equal(text("#play-label"), "Listen live");
  await click();
  assert.equal(text("#play-label"), "Pause radio");

  source = {
    ...source,
    server_name: "Music &amp; More",
    title: "The Clock&#8209;Shop of Tomorrow (V2)",
    artist: "&#x1F3B9; &quot;Keys&quot; &apos;n&apos; Strings",
  };
  await poll();
  assert.equal(text("#station-name"), "Music & More");
  assert.equal(text("#track-title"), "The Clock\u2011Shop of Tomorrow (V2)");
  assert.equal(text("#track-detail"), "🎹 \"Keys\" 'n' Strings");

  source = { ...source, title: "&lt;b&gt;Literal&lt;/b&gt; &amp;#8209; &#x110000; &#xD800; &unknown;" };
  await poll();
  assert.equal(text("#track-title"), "<b>Literal</b> &#8209; &#x110000; &#xD800; &unknown;");
  assert.equal(recent.children[0].children[0].textContent, "<b>Song</b>");

  source = [source];
  await poll();
  assert.equal(text("#broadcast-status"), "On air");
  assert.equal(recent.children.length, 2);
  history = undefined;
  await poll();
  assert.equal(text("#broadcast-status"), "On air");
  assert.equal(recent.children.length, 2);
  history = { current: false, tracks: Array.from({ length: 8 }, (_, i) => [`Previous ${i}`, ""]) };
  source = undefined;
  await poll();
  assert.equal(text("#broadcast-status"), "Off air");
  assert.equal(text("#track-title"), "Stream unavailable");
  assert.equal(text("#listeners"), "Live listeners: —");
  assert.equal(recent.children.length, 6);

  history = { current: false, tracks: [["Do Nothing With Me", ""], ["Do Nothing With Me (V2)", ""]] };
  await poll();
  const link = recent.children[0].children[0].children[0];
  assert.equal(link.tagName, "a");
  assert.equal(link.textContent, "Do Nothing With Me");
  assert.equal(link.href, "https://sekor.eu.org/corpusant-riffusion/?id=0d158d08-9bb0-4b20-aefd-28cd0800c024");
  assert.equal(link.target, "_blank");
  assert.equal(recent.children[1].children[0].textContent, "Do Nothing With Me (V2)");
  assert.equal(recent.children[1].children[0].children.length, 0);
});
