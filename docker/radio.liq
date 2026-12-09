# Rust edits the playlist and sends commands, not executable Liquidsoap code.
settings.log.file.set(false)
settings.log.stdout.set(true)
settings.server.telnet.set(true)
settings.server.telnet.bind_addr.set("127.0.0.1")
settings.server.telnet.port.set(1234)

station_name = getenv("STATION_NAME")
library = playlist(id="library", mode="randomize", reload_mode="watch", "/music/playlist.m3u")
requests = request.queue(id="requests")
jingles = playlist(id="jingles", mode="random", reload_mode="watch", "/music/jingles/playlist.m3u")
jingles = metadata.map(update=false, fun (_) -> [("title", station_name)], jingles)

# Read the atomic setting at track boundaries; zero disables jingles.
def jingle_every() =
  if file.exists("/music/jingles/every.txt") then
    max(0, int_of_string(default=0, string.trim(file.contents("/music/jingles/every.txt"))))
  else
    0
  end
end

# The shared volume belongs to Liquidsoap; nginx can only read the snapshot.
# Store the in-progress song as well so a restart doesn't lose it.
history_path = getenv("RADIO_HISTORY_PATH")
history = ref([])
current_song = ref(false)

def save_history() =
  if history_path != "" then
    try
      let json.stringify[compact=true] data = {current = !current_song, tracks = !history}
      temp = history_path ^ ".tmp"
      file.write(data=data, temp)
      if not process.test("mv -f -- #{process.quote(temp)} #{process.quote(history_path)}") then
        log.important(label="history", "Could not publish playback history")
      end
    catch err do
      log.important(label="history", "Could not write playback history: #{err.message}")
    end
  end
end

def trim_history(limit, tracks) =
  list.map(snd, list.filter(fun (pair) -> fst(pair) < limit, list.mapi(fun (i, track) -> (i, track), tracks)))
end

def load_history() =
  if history_path != "" then
    try
      if file.exists(history_path) then
        let json.parse (saved : {current : bool, tracks : [(string * string)]}?) = file.contents(history_path)
        if null.defined(saved) then
          history := trim_history(6, null.get(saved).tracks)
        end
      end
    catch err do
      log.important(label="history", "Could not read playback history: #{err.message}")
    end
    save_history()
  end
end

def record_track(m) =
  if history_path != "" then
    if list.assoc(default="", "radio_history_song", m) == "true" then
      title = string.trim(list.assoc(default="", "title", m))
      filename = list.assoc(default="", "filename", m)
      name = if title != "" then title else
        base = list.last(default="", r/\//.split(filename))
        ext = file.extension(base)
        if base == "" then "Untitled track" else string.sub(base, start=0, length=string.length(base)-string.length(ext)) end
      end
      artist = list.assoc(default="", "artist", m)
      history := trim_history(7, list.cons((name, artist), !history))
      current_song := true
      save_history()
    elsif !current_song then
      # The last song now counts as recent, even if a jingle is on the air.
      current_song := false
      history := trim_history(6, !history)
      save_history()
    end
  end
end

load_history()

# Queued and automatic songs both count. A playing jingle finishes before requests.
songs = fallback(track_sensitive=false, [requests, library])
songs = metadata.map(fun (_) -> [("radio_history_song", "true")], songs)
rotation = rotate(weights=[
  {max(1, jingle_every())},
  {if jingle_every() > 0 and songs.is_ready() then 1 else 0 end}
], [songs, jingles])
# Missing jingles do not block songs; an empty song library broadcasts silence.
radio = fallback(track_sensitive=false, [rotation, blank()])
radio.on_track(record_track)
# Keep the internal marker out of the public stream metadata.
radio = metadata.map(update=false, fun (m) -> list.filter(fun (item) -> fst(item) != "radio_history_song", m), radio)
server.register(namespace="radio", description="Skip the current track.", "skip",
  fun (_) -> begin radio.skip(); "OK" end)

output.icecast(
  %mp3(bitrate=128),
  host="icecast", port=8000,
  password=getenv("ICECAST_SOURCE_PASSWORD"),
  mount="/radio.mp3",
  name=station_name,
  description="Independent radio, broadcasting around the clock.",
  public=false,
  radio
)
