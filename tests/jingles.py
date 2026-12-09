"""Run after building the Liquidsoap image: python3 tests/jingles.py [engine image]."""
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import wave

engine, image = sys.argv[1:] or ["docker", "radio-liquidsoap"]
station_name = "Test Station"
root = pathlib.Path(tempfile.mkdtemp(prefix="radio-jingles-check-"))
music = root / "music"
jingles = music / "jingles"
jingles.mkdir(parents=True)
music.chmod(0o755)
jingles.chmod(0o755)
history_dir = root / "history"
history_dir.mkdir(mode=0o777)
history_dir.chmod(0o777)
snapshot = history_dir / "history.json"

# Tiny valid WAVs need no ffmpeg or test framework.
for name in ["song1", "song2", "queued", "jingle1", "jingle2"]:
    path = (jingles if name.startswith("jingle") else music) / f"{name}.wav"
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(2)
        audio.setsampwidth(2)
        audio.setframerate(44100)
        audio.writeframes(bytes(44100 * 4))
    path.chmod(0o644)

(music / "playlist.m3u").write_text(
    '#EXTM3U\nannotate:title="Song 1",artist="Song Artist":/music/song1.wav\n'
    'annotate:title="Song 2",artist="Song Artist":/music/song2.wav\n'
)
jingle_playlist = (
    '#EXTM3U\nannotate:title="Jingle 1",artist="Jingle Artist":/music/jingles/jingle1.wav\n'
    'annotate:title="Jingle 2",artist="Jingle Artist":/music/jingles/jingle2.wav\n'
)
station = pathlib.Path(__file__).resolve().parents[1] / "docker/radio.liq"
script = root / "check.liq"
# Exercise the actual station pipeline, replacing only its network output.
script.write_text(station.read_text().split("output.icecast(", 1)[0] + '''
ignore(requests.push(request.create("annotate:title=\\"Song queued\\",artist=\\"Song Artist\\":/music/queued.wav")))
played = ref(0)
def check_track(metadata) =
  title = list.assoc(default="", "title", metadata)
  if title != "" then
    if list.assoc(default="", "radio_history_song", metadata) != "" then exit(2) end
    print("CHECK " ^ title ^ "|" ^ list.assoc(default="ABSENT", "artist", metadata))
    played := !played + 1
    # Test-only exit: do not join the streaming thread from its own callback.
    if !played >= 6 then exit(0) end
  end
end
radio.on_track(check_track)
output.dummy(radio)
''')
script.chmod(0o644)

for every, available, expected in [
    (2, True, [False, False, True] * 2),
    (1, True, [False, True] * 3),
    (0, True, [False] * 6),
    (2, False, [False] * 6),
]:
    before = json.loads(snapshot.read_text())["tracks"] if snapshot.exists() else []
    (jingles / "every.txt").write_text(f"{every}\n")
    (jingles / "playlist.m3u").write_text(jingle_playlist if available else "#EXTM3U\n")
    for path in [music / "playlist.m3u", jingles / "playlist.m3u", jingles / "every.txt"]:
        path.chmod(0o644)
    result = subprocess.run([
        engine, "run", "--rm", "--network", "none", "--read-only", "--tmpfs", "/tmp",
        "--env", f"STATION_NAME={station_name}",
        "--env", "RADIO_HISTORY_PATH=/history/history.json",
        "--volume", f"{history_dir}:/history",
        "--volume", f"{music}:/music:ro", "--volume", f"{script}:/etc/check.liq:ro",
        "--entrypoint", "liquidsoap", image, "/etc/check.liq",
    ], capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
    tracks = re.findall(r"^CHECK (.*?)\|(.*)$", result.stdout, re.MULTILINE)
    assert len(tracks) == 6, result.stdout + result.stderr
    assert [title == station_name for title, artist in tracks] == expected, tracks
    assert all(artist == ("ABSENT" if title == station_name else "Song Artist") for title, artist in tracks), tracks
    assert any(title == "Song queued" for title, artist in tracks), tracks
    current = not expected[-1]
    actual = json.loads(snapshot.read_text())
    songs = [[title, artist] for title, artist in reversed(tracks) if title != station_name]
    assert actual == {"current": current, "tracks": (songs + before)[: 6 + int(current)]}, actual
    print(f"PASS: every={every}, jingles available={available}: {tracks}")

print(f"Test audio retained at {root}")
