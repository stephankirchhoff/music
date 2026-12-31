<img src="src/assets/icon.svg" width="88" alt="">

# Music

A music, podcast and audiobook player for Linux that also looks after your library.
Tags, covers and playlists live in your files, not in a database.

![The library](docs/library.png)

- Plays MP3, FLAC, M4A and M4B, with a queue, a 10-band equalizer and a full-screen player in the colours of the cover.
- Edits tags and covers for one track or a whole library.
- **Fix-ups**: one card at a time for whatever is missing or oddly named.
- Podcasts and audiobooks are kept apart from music and remember where you stopped.
- Rips audio CDs to FLAC, with names from MusicBrainz.
- Syncs a selection to a simple USB music player.
- Light, Dark or Black, with an accent colour of your choice.

| Full-screen player | Fix-ups |
|---|---|
| ![Full-screen player](docs/player.png) | ![Fix-ups](docs/fix-ups.png) |

## Works well with Spindle

[![Spindle on the round screen of the FiiO Snowsky Disc: player, library, album covers and focus mode](https://raw.githubusercontent.com/stephankirchhoff/spindle-snowsky-disc/main/docs/screens.png)](https://github.com/stephankirchhoff/spindle-snowsky-disc)

**[Spindle](https://github.com/stephankirchhoff/spindle-snowsky-disc)** is the sister project: a custom interface for the FiiO Snowsky Disc,
a small music player with a round touchscreen. Look after your library in Music, and the same folders, tags, covers and playlists work in Spindle.

It is a prototype: you can try it in a web browser, but it does not run on the Disc yet.

## Install

For Linux on 64-bit Intel and AMD computers. This downloads the latest version, checks it, and adds Music to your app menu:

    curl -fsSL https://raw.githubusercontent.com/stephankirchhoff/music/main/install.sh | bash

No sudo. The app goes to `~/.local/share/music-app`, settings are kept in `~/.config/Music`.

Or [download the AppImage](https://github.com/stephankirchhoff/music/releases/latest/download/Music-x86_64.AppImage), make it executable and open it.

On first start click "Choose folder" and pick the folder that holds your music, for example the mounted share of a NAS.

To take the app off again (music, tags and settings stay):

    curl -fsSL https://raw.githubusercontent.com/stephankirchhoff/music/main/install.sh | bash -s -- --remove

## Updates

Music looks for a new version on GitHub after it starts and every six hours, downloads it in the background and installs it
when you close the app. "Update ready" in the sidebar shows what is new and restarts right away if you like.
Turn it off, or check by hand, under Settings, Updates.

## Settings

"Settings" sits at the bottom of the sidebar (Ctrl+,). Everything there is kept on this computer.

- Appearance: theme (System, Light, Dark, Black), accent (ten colours or any colour code),
  display size 100% to 150%, reduce motion, system title bar.
- Playback: pick up the last queue and spot, speed for podcasts and audiobooks, equalizer.
- Library: music folder, names of the podcast and audiobook folders, size of new covers, limit for the replace list.
- Fix-ups: which kinds of cards you want to see, and bring back cards marked "Not needed".
- Devices, storage, updates and a list of keyboard shortcuts.

The colours are the token blocks at the top of `src/renderer/theme.css`.

## Window

Music draws its own window header: drag it to move the window, with minimize, maximize and close on the right.
It shows the current track in the middle and turns see-through over the full-screen player and sync screen.
If moving or resizing misbehaves on your desktop, turn on "System title bar" in Settings, or start with:

    MUSIC_SYSTEM_FRAME=1 ~/.local/share/music-app/Music.AppImage

## What it does

- Reads MP3, FLAC, M4A and M4B from the chosen folder, including subfolders.
- Track lists sort by title, artist, album or time: click a column header (again to reverse, a third time to reset).
- Albums, artists, tracks, with embedded covers (or cover.jpg / folder.jpg in the album folder).
- Player with queue, shuffle, repeat, seeking, media keys, Space to play or pause.
- Full-screen player: click the cover or the arrows icon at the far right of the player bar.
  Cover in the middle, up-next list, and a background in the cover's colours that moves with the music:
  a gentle swell on bass, mids and highs. "Motion on/off" at the bottom left keeps the background still. Volume is the icon at the top right
  (hover or click for the slider, scroll to change), the output picker sits at the bottom right. Esc closes.
- Equalizer (slider icon in the player bar): 10 bands plus preamp, live response curve, 16 presets,
  your own presets, on/off switch. Settings are stored on this computer.
- Output picker (headphone icon next to the volume): choose speakers, headphones or Bluetooth.
  The choice is remembered, and playback falls back to the system default if that output is gone.
- Tag editor for one or many tracks. Changes are written straight into the files.
  With several tracks selected, only the fields you change are written.
  Several artists are separated with ";". A comma stays part of the name ("Tyler, The Creator"), unless the
  file already lists several artists.
- If the music folder drops out (NAS offline), Music keeps what it knows and shows "Folder not reachable".
  A damaged file in `.music` is set aside as `<name>.damaged` and never overwritten without a copy.
- Covers: embed a JPG or PNG into the files, or remove it.
- Podcasts are kept apart from music. A file counts as a podcast when it sits in a
  top-level folder called "Podcasts" or has the genre "Podcast".
  Episodes remember where you stopped and show New, in progress or Played.
- Audiobooks have their own section. A file counts as an audiobook when it sits in a
  top-level folder called "Audiobooks" or has the genre "Audiobook".
  Each chapter remembers its position, and every book has a "Continue" button.
  Book title and author come from the tags. Where tags are missing, Music works them out from the folders
  (`Audiobooks/Author/Book/` or `Audiobooks/Author - Book/`) or, for a single file directly in the
  Audiobooks folder, from the file name (`Author - Book.mp3`, `Book by Author.mp3`). Each loose file is its own book.
  A fix-up card offers to write those names into the file, already filled in.
- Playlists are plain .m3u8 files in a "Playlists" folder inside your library, with relative paths.
  Any other player can read them.

## Fix-ups

"Fix-ups" in the sidebar shows one card per thing that is missing: covers, artist pictures,
album or artist names, track numbers, year, genre. The badge shows how many are open.

- Image cards: drop an image on the card, press Ctrl+V with an image or an image link in the
  clipboard, or use "Choose file". "Search the web" opens an image search in your browser.
- Name cards: type, or click the suggestion taken from the folder name.
- Odd names, one card per name: titles, artists and albums with underscores, dots used as spaces, file endings,
  leading track numbers, "Artist - Title" in the title, or leftovers like "(Official Video)" and
  website names. Each card shows the old name and a suggestion you can edit. Enter fixes it, "Keep as is" skips it for good.
- Genre cards offer one-click genres. The header counts what you fixed today and in total.
- Left arrow or swipe left: later. Enter or swipe right: save. Del: not needed (never asked again).
- Covers are converted to JPEG (max 1000 px unless you change it in Settings, quality 85) and embedded into every file of the album.
  The tag editor uses the same conversion.
- "Shrink large covers" (top right of Fix-ups) finds embedded covers over 1000 px or 350 KB in MP3 and
  FLAC files, shows how much space it would free, and recompresses them after you confirm.
  The audio itself is not touched.
- Artist pictures are saved in
  `<library>/.music/artists/` because audio files have no place for them.

## Audio CD: rip to FLAC

Put an audio CD in the drive. "Audio CD" appears under Devices in the sidebar.

One-time setup (two small system tools):

    sudo dnf install cdparanoia flac

- Album, artist, year and track names are looked up at MusicBrainz by the disc's fingerprint. If several
  releases match you can choose. Everything can be edited before ripping. The cover comes from the
  Cover Art Archive, or drop, paste or choose your own.
- Reading uses cdparanoia with full error correction. "Read every track twice and compare" reads each
  track a second time and only accepts it when both reads are identical (a third read decides if they differ).
- "Strict on damaged spots" fails a track instead of saving it with a glitch.
- Tracks are encoded to FLAC (lossless, checked by the encoder), tagged, given the cover and saved to
  `Music/Artist/Album/NN Title.flac`, or to your Audiobooks folder with "This is an audiobook".
- A `rip-log.txt` in the album folder records how each track was read and its audio checksum.
- Not included: AccurateRip comparison against other people's rips, and drive offset correction.

## Replace list

For copies you want to swap for a proper version, such as whole albums saved as one file.
Right-click an album or track and choose "Add to replace list", or use the suggestions on the page
(music files longer than 20 minutes). "Find the CD" opens a web search, "Copy as text" gives you a shopping list.
After ripping a CD that matches an entry, Music offers to delete the old copy.

## Deleting

Right-click an album, artist or track and choose "Delete from library…". Music always asks first.
Files go to the trash where the drive has one. On drives without a trash (usual for network drives)
it asks a second time before deleting permanently.

## Sync to a music player

Works with players that show up as a USB drive when you plug them in. The first time, click "Choose device" on the sync page
and pick the drive. After the first sync Music recognises the player, shows a full-screen notice when you plug it in and opens the sync page on request.
Tick playlists, podcast shows, audiobooks and albums, then "Sync now".
The page shows storage use, what is selected and what the next sync will change.
Click the device name to rename it.

What the sync does:

- Music goes to `Audio/Album/<Artist>/<Album>/NN Title.ext`, podcasts to `Audio/Podcasts/<Show>/Title.ext`,
  audiobooks to `Audio/Audiobooks/<Author>/<Book>/NN Title.ext`.
  Many simple players show the file name while playing, so files are named from the tags.
- MP3 copies get ID3v2.3 tags. Covers are removed from the copies (optional). Your library files are not changed.
- Playlists are written as `.m3u` in the player's top level, in the form simple players understand:
  backslashes, Windows line ends, relative paths.
- While syncing, a full-screen view shows the current cover, overall and per-file progress, speed and time left.
  Data is written straight through to the player in small blocks, so the bars move as it really lands there. Cancel stops cleanly, and the next sync continues.
- "Hide" keeps the sync running in the background. While it runs, the "Sync to device" entry in the sidebar
  turns into a progress chip: click it for the sync page, "Show" for the full sync screen.
- Only changed files are copied on the next sync. Deselected items are removed from the player.
- Music only ever changes or removes files it copied itself (listed in `.music-sync.json` on the player).
  Anything you put there by hand stays.
- "Remove Mac leftovers" deletes hidden Mac files (.Spotlight-V100, .fseventsd, .Trashes, ._ files) after asking.

Eject the player before unplugging.

## Saving tags

Tags are saved in the background, so the app stays usable. Changing tags in a very large file
(a two-hour mix, an audiobook) can mean the whole file is rewritten. On a network drive that takes
a minute or two. Fix-up cards move on at once and save in the background, in order.
If you close the app while saves are running, it waits until they are written and then closes by itself.

## Where things are stored

| What | Where |
|---|---|
| Tags, covers | Inside the audio files |
| Playlists | `<library>/Playlists/*.m3u8` |
| Podcast and audiobook positions | `<library>/.music/state.json` |
| Artist pictures | `<library>/.music/artists/*.jpg` |
| Dismissed fix-ups | `<library>/.music/todo.json` |
| Device selection and options | `<library>/.music/device.json` |
| Settings and speed cache (tag index, cover thumbnails) | `~/.config/Music/` on this PC. The cache is rebuilt from the files. |

## Shortcuts

Space play or pause. Ctrl+F search. Ctrl+A select all. Enter play selection.
Ctrl or Shift click to select several tracks. Right-click for the menu.

## Not in this version yet

Podcast feed subscriptions, chapter marks inside single-file M4B books, moving or renaming library files, drag and drop.

## Build it yourself

    npm install
    npm start            # run from the source
    npm run dist         # build dist/Music-x86_64.AppImage

Close the installed Music first, only one runs at a time.

To release a new version: raise `version` in `package.json`, describe it in `CHANGELOG.md` and push to `main`.
GitHub builds the AppImage and publishes the release, and every installed copy picks it up from there.

## Licence

[GPL 3.0 or later](LICENSE), © 2026 Stephan Kirchhoff.
Music uses [Electron](https://www.electronjs.org) (MIT), [node-taglib-sharp](https://github.com/benrr101/node-taglib-sharp) (LGPL 2.1),
[electron-updater](https://www.electron.build/auto-update) (MIT) and the typeface [Instrument Sans](src/renderer/fonts/OFL.txt) (OFL 1.1).
