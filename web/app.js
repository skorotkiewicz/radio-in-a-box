"use strict";

const audio = document.querySelector("#audio");
const button = document.querySelector("#play-button");
const message = document.querySelector("#player-message");
const volume = document.querySelector("#volume");
const mute = document.querySelector("#mute-button");
const copy = document.querySelector("#copy-button");
const recent = document.querySelector("#recent-tracks");
let archiveUrl;
const clipId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
let lastHistory;
let historyRows = null;
let replayIds = new Map();

function syncPlayback() {
  const playing = !audio.paused && !audio.error;
  document.querySelector("#play-icon").textContent = playing ? "Ⅱ" : "▶";
  document.querySelector("#play-label").textContent = playing ? "Pause radio" : "Listen live";
}

function syncPause() {
  globalThis.radioSignal?.stop();
  message.textContent = "";
  syncPlayback();
}

button.addEventListener("click", async () => {
  if (!audio.paused && !audio.error) {
    audio.pause();
    audio.load();
    syncPause();
    return;
  }
  // Reconnect at the live edge instead of replaying a paused buffer.
  audio.src = "/radio.mp3";
  message.textContent = "Connecting to the stream…";
  globalThis.radioSignal?.prepare(audio);
  try {
    await audio.play();
  } catch (error) {
    if (error.name !== "AbortError") {
      message.textContent = "Couldn't connect. Try again.";
    }
    syncPlayback();
  }
});

audio.addEventListener("play", syncPlayback);
audio.addEventListener("pause", syncPause);
audio.addEventListener("ended", syncPause);
audio.addEventListener("playing", () => {
  globalThis.radioSignal?.start();
  message.textContent = "";
});
audio.addEventListener("waiting", () => {
  globalThis.radioSignal?.stop();
  message.textContent = "Buffering…";
});
audio.addEventListener("error", () => {
  globalThis.radioSignal?.stop();
  message.textContent = "Stream disconnected. Press Listen live to reconnect.";
  syncPlayback();
});

function syncVolume() {
  volume.value = Math.round(audio.volume * 100);
  mute.textContent = audio.muted ? "Unmute" : "Mute";
}

// Some mobile browsers let listeners adjust playback volume only on the device.
const initialVolume = audio.volume;
const testVolume = initialVolume === .5 ? 1 : .5;
audio.volume = testVolume;
document.querySelector("#volume-control").hidden = audio.volume !== testVolume;
audio.volume = initialVolume;
volume.addEventListener("input", () => {
  audio.volume = Number(volume.value) / 100;
  audio.muted = false;
});
mute.addEventListener("click", () => { audio.muted = !audio.muted; });
audio.addEventListener("volumechange", syncVolume);
syncVolume();

if (globalThis.navigator?.clipboard) {
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const feedback = document.querySelector("#copy-message");
    try {
      await navigator.clipboard.writeText(document.querySelector("#stream-link").href);
      feedback.textContent = "Stream link copied.";
    } catch {
      feedback.textContent = "Couldn't copy. Use the MP3 stream link.";
    }
  });
}

button.hidden = false;
document.querySelector("#player-controls").hidden = false;
audio.hidden = true;

function titleKey(title) {
  return title.trim().normalize("NFC");
}

async function loadReplayIds() {
  try {
    const config = await fetch("/replay-config.json", { signal: AbortSignal.timeout(3000) });
    if (!config.ok) return;
    const { archiveUrl: configuredUrl } = await config.json();
    if (typeof configuredUrl !== "string") return;
    const archive = new URL(configuredUrl);
    if (archive.protocol !== "https:" || archive.username || archive.password || archive.search || archive.hash) return;
    if (!archive.pathname.endsWith("/")) archive.pathname += "/";

    const response = await fetch(new URL("songs.json", archive).href, {
      credentials: "omit", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return;
    const data = await response.json();
    if (!Array.isArray(data?.clips)) return;
    const index = new Map();
    for (const clip of data.clips) {
      if (typeof clip?.title !== "string") continue;
      const key = titleKey(clip.title);
      if (!key) continue;
      // A repeated title is ambiguous even if only one version is public.
      const id = clip.privacy === "public" && typeof clip.id === "string" && clip.id.length === 36 && clipId.test(clip.id)
        ? clip.id : null;
      index.set(key, index.has(key) ? null : id);
    }
    archiveUrl = archive.href;
    replayIds = index;
    renderHistory();
  } catch {
    // History and playback still work when the archive is unavailable.
  }
}

function renderHistory() {
  if (!historyRows) return;
  const rows = historyRows.map(([title, artist]) => [title, artist, replayIds.get(titleKey(title))]);
  const snapshot = JSON.stringify(rows);
  if (snapshot === lastHistory) return;
  recent.replaceChildren(...rows.map(([title, artist, id]) => {
    const item = document.createElement("li");
    const track = document.createElement("strong");
    if (id) {
      const link = document.createElement("a");
      link.href = `${archiveUrl}?id=${id}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = title;
      track.append(link);
    } else {
      track.textContent = title;
    }
    item.append(track);
    if (artist) {
      const byline = document.createElement("span");
      byline.textContent = artist;
      item.append(byline);
    }
    return item;
  }));
  lastHistory = snapshot;
}

async function refreshHistory() {
  const empty = document.querySelector("#recent-empty");
  try {
    const response = await fetch("/history.json", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("History unavailable");
    const { current, tracks } = await response.json();
    if (typeof current !== "boolean" || !Array.isArray(tracks)) throw new Error("Invalid history");
    const start = current ? 1 : 0;
    historyRows = tracks.slice(start, start + 6).filter(
      (track) => Array.isArray(track) && track.length === 2 && track.every((value) => typeof value === "string")
    );
    renderHistory();
    empty.hidden = historyRows.length > 0;
    empty.textContent = "No recently played tracks yet.";
  } catch {
    empty.textContent = "Recent tracks are temporarily unavailable.";
  }
}

// Icecast may escape metadata before it reaches its JSON status feed.
// Decode one layer of XML entities; render the result via textContent only.
function metadataText(value) {
  if (typeof value !== "string") return "";
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(?:(amp|lt|gt|quot|apos)|#([0-9]+)|#[xX]([0-9a-fA-F]+));/g,
    (entity, name, decimal, hex) => {
      if (name) return entities[name];
      const point = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
      if (!(point > 0 && point <= 0x10ffff) || (point >= 0xd800 && point <= 0xdfff)) return entity;
      return String.fromCodePoint(point);
    });
}

async function refreshStation() {
  const status = document.querySelector("#broadcast-status");
  const title = document.querySelector("#track-title");
  try {
    const response = await fetch("/status-json.xsl", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Status unavailable");
    const data = await response.json();
    const sources = data.icestats?.source;
    const source = (Array.isArray(sources) ? sources : [sources]).find(
      (item) => item && typeof item.listenurl === "string" && new URL(item.listenurl).pathname === "/radio.mp3"
    );
    if (!source) throw new Error("Stream offline");
    status.textContent = "On air";
    status.classList.add("online");
    status.classList.remove("offline");
    const name = metadataText(source.server_name) || "My Radio";
    document.querySelector("#station-name").textContent = name;
    document.title = `${name} · Live radio`;
    const track = metadataText(source.title);
    const artist = metadataText(source.artist);
    title.textContent = track || "Live stream";
    document.querySelector("#track-detail").textContent = artist;
    const listeners = Number(source.listeners);
    document.querySelector("#listeners").textContent = `Live listeners: ${Number.isFinite(listeners) ? listeners : "—"}`;
  } catch {
    status.textContent = "Off air";
    status.classList.remove("online");
    status.classList.add("offline");
    title.textContent = "Stream unavailable";
    document.querySelector("#track-detail").textContent = "Try again in a moment.";
    document.querySelector("#listeners").textContent = "Live listeners: —";
  }
}

async function refresh() {
  await Promise.all([refreshStation(), refreshHistory()]);
  setTimeout(refresh, 15000);
}

refresh();
loadReplayIds();
