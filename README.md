# Radio

A self-hosted radio station: Icecast streams MP3, Liquidsoap rotates your music,
a Rust CLI manages it, and a lightweight webpage lets people listen.
The listener page has no frontend build step.

![Radio player showing the current track, live waveform and spectrum, and recently played songs](radio.png)

## Start

Install Docker with Compose v2 (supporting `up --wait`) and Rust, then run from
this directory:

```sh
cargo install --path . --locked
radio init
radio add /path/to/music/
radio start
```

Open **http://localhost:8080**. The direct MP3 stream is
**http://localhost:8080/radio.mp3**. An empty library broadcasts silence.
Only stream music you have permission to broadcast.

If you prefer not to install the CLI, use `cargo run -- <command>`.
Keep running commands from this project directory.

## Share the station

Open `/about.html` for a single-file introduction to **my gen music :3**. It
links to the public station and direct MP3 stream, and has no script, font, or
image dependencies. The main player at `/` is unchanged. For another station,
edit the name and public URLs in `web/about.html`. If you change the embedded
stylesheet, update its `style-src` SHA-256 hash in `docker/nginx.conf` before
reloading nginx.

## Develop the listener page

Run `just dev` and open **http://localhost:8081**. The command initializes
missing station files and starts a separate Compose project with the same music
library. The listener page and Icecast admin port (`8001`) bind to localhost.
Refresh the browser after editing `web/`. Press Ctrl+C to stop the development
station.

## Manage live playback

```sh
radio list
radio add '/path/to/Another Track.flac'
radio queue 'Another Track.flac'
radio skip
radio reload
radio status
radio logs
radio stop
```

The `.liq` script is the stable audio engine, not a generated script per song.
Rust copies complete tracks into `music/`, appends their container paths to
`music/playlist.m3u`, and Liquidsoap watches the playlist for live changes.
Queued tracks take priority over the shuffled library. Skip and reload use
Liquidsoap's command socket via `docker compose exec`, without a public
management port. Track changes do not restart the stream.

Imports support MP3, Ogg, FLAC, WAV, M4A, and AAC. Actual decoding depends on
the file's codec. Pass files, directories, or shell-expanded wildcards:

```sh
radio add /path/to/music/           # Includes all nested directories
radio add /path/to/*                # Your shell expands the wildcard
```

Unsupported files and symlink directories are skipped. Imports are flattened
into `music/`: files are copied, not moved, and duplicate names are rejected
without overwriting anything. A duplicate or I/O error stops the import;
already imported tracks are kept. Use one CLI importer at a time.
If disk or playlist writing fails, the copied file is retained for manual
recovery rather than deleted. To edit the rotation,
edit `music/playlist.m3u` and run `radio reload`; it contains `/music/filename`
paths, one per line. You can also edit `docker/radio.liq` for advanced audio
behavior, then run `radio restart`.

## Jingles

```sh
radio init                       # Safe upgrade: existing files stay untouched
radio jingles add /path/to/jingles/
radio jingles list
radio jingles every 3            # One random jingle after every 3 songs
radio restart                    # Once after upgrading to the jingle-aware script
```

Jingles use their own `music/jingles/playlist.m3u`, with the same recursive
imports and duplicate protection as songs. `every 0` disables them (the default).
The interval is saved in `music/jingles/every.txt` and can be changed live with
`radio jingles every N`, without restarting. Imported jingles are watched live.
Normal and queued songs both count; skipped/interrupted songs count as a turn.
A playing jingle finishes before queued songs begin. Missing jingles are skipped;
without any ready songs the stream stays silent. The rotation counter resets on
restart; interval changes take effect at subsequent track boundaries.

## Recently played

The station records songs as they go on air, so listeners see the same last six
songs even when opening the page after they've played. The current song stays
in Now playing; during a jingle the preceding song moves into the history.
Jingles and silence are not recorded. Queued songs are included.

To upgrade an existing station, run `radio restart` from the updated checkout
(or `docker compose up -d --build --force-recreate --wait`). This adds a Docker
volume named `history` within your Compose project, so dev and production keep
separate lists. History starts when you upgrade, survives ordinary restarts
and `docker compose down`, and is deleted by `docker compose down -v`.
The listener page reads `/history.json` from the same origin as the stream.

### Optional: link to a [Sleeve Notes](https://github.com/skorotkiewicz/corpusant-riffusion) archive

Replay links are off by default. Recently played works without them, and no
external archive is contacted. To enable links for your station:

1. Create `web/replay-config.json` with the public HTTPS URL
   of your own Sleeve Notes viewer, for example:

   ```json
   {"archiveUrl": "https://music.example.org/sleeve-notes/"}
   ```

2. In your deployment's `docker/nginx.conf`, allow **only the catalog URL** in
   `connect-src`, e.g. `connect-src 'self' https://music.example.org/sleeve-notes/songs.json;`.
   The archive must allow cross-origin reads of `songs.json` from your radio.
3. Deploy the files, run `docker compose exec web nginx -s reload`, and refresh
   the player. To turn links off, remove `web/replay-config.json` and restore
   `connect-src 'self';` in your nginx policy.

Only titles that uniquely match public catalog entries link out. Unknown,
ambiguous, and non-public titles remain plain text. The archive is not needed
for streaming or shared station history.

## Station settings

`radio init` creates `.env` with three independent random passwords. It never
overwrites existing configuration or music. On Unix, `.env` is owner-only;
it and your music are ignored by Git and excluded from Docker build contexts.
Back up `.env` and `music/` privately.

Edit `.env`, then run `radio restart` to apply changes:

```dotenv
STATION_NAME=My Radio
RADIO_BIND=127.0.0.1
RADIO_PORT=8080
ICECAST_PORT=8000
```

Keep the generated password lines. If you replace passwords, use at least
24 alphanumeric characters; XML-special characters are deliberately rejected.
The listener page gets the station name, current track, and listener count
from Icecast. Its stream and status requests use the same origin.

Icecast's admin page is **http://localhost:8000/admin/**, with username `admin`
and `ICECAST_ADMIN_PASSWORD` from `.env`. That port is bound to localhost only.
The webpage proxies only the stream and public status, not admin endpoints.

## Public station

The default binds the website to localhost. To allow other machines to listen,
set `RADIO_BIND=0.0.0.0` and run `radio restart`. For internet access, put an HTTPS
reverse proxy in front of port 8080, configure DNS and firewall rules, and
keep Icecast's admin port and Docker socket private. The included stack does
not provision a domain or TLS certificates. Icecast defaults to 100 listeners;
adjust `docker/icecast.sh` and available bandwidth if you need more.

All services restart automatically and have health checks. The audio services
run as non-root users with read-only filesystems and temporary writable space.
Stopping or recreating containers does not remove your music or settings.

## Checks

```sh
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
node --check web/app.js
node --test tests/web.test.cjs
# After building the station images (no live station needed):
python3 tests/jingles.py
# After radio init:
docker compose config --quiet
# With a running Docker daemon:
radio start
curl -f http://localhost:8080/status-json.xsl
curl -f --max-time 3 http://localhost:8080/radio.mp3 -o /tmp/radio-sample.mp3
```

The stream curl will normally exit with timeout code 28: a live stream does
not end. Confirm that it received audio bytes. Use `radio logs` for decoder
or connection errors. Edit frontend files in `web/` directly; no rebuild is
needed, only a browser refresh.
