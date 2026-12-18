# Changelog

All notable changes to Roost HQ. Releases are git tags (`v0.1.0`); the default
"stable" update channel installs the newest tag.

## Unreleased

### Added
- **Calendar links.** Follow a public iCal/ICS link (iCloud, Outlook, Proton, a school or team
  site, or Google's "secret address in iCal format") as a read-only calendar: Settings, Calendars,
  "Follow a calendar link". Paste a `webcal://` or `https://` link; the server fetches it, copies
  the next year of events (recurring events, all-day and multi-day events, exceptions and
  cancellations included) and refreshes about every 15 minutes. It behaves like any other calendar:
  color, location scoping, the month grid, the agenda and the kiosk. Events cannot be edited in
  Roost (the source wins), "Refresh now" and "Change link" are on each row, and a failed refresh
  keeps the last good copy and says why. The link is stored encrypted (private links carry a
  secret) and is never sent back to the browser. The server refuses links that point inside its
  own network (set `ICS_ALLOW_PRIVATE=1` to allow a calendar served from your own LAN).

### Changed
- Screensaver layout editor: the "Start from" buttons now ask before resetting, naming the widgets they would move, so one stray tap cannot wipe a layout you arranged.
- Screensaver layout editor preview: lists now fill to the "most rows" you chose (Today up to 10, Countdowns up to 4, Forecast up to 7 days) so you can see how far they reach, and the clock previews as 11:59 PM, the widest it can get.
- New **Owner Settings** page (owner only) for everything that applies to the whole install:
  families, app updates, the shared Holidays calendar, the Learning question bank, and the
  default icon set. It replaces the owner-only "Instance" tab in Family Settings, which is now
  only about the one family. Old `?tab=instance` links forward to the new page.
- Settings screens rebuilt around collapsible groups on every level, each nesting level on a
  clearly different background so a group no longer blends into the box holding it. Phones get
  a one-row tab bar and 48px tap targets. Each display is one group with "What it shows",
  "Look", "Sound, bedtime and keyboard" and "Screensaver" inside it; every person on the
  Family tab, every feature on the Features tab and every icon category is collapsible too.
  Locations moved from its own tab into the Family tab.

### Fixed
- Screensaver countdowns showed an icon's internal name (like "emoji_1f6fb") as text instead of the icon.
- A countdown whose day has passed no longer sticks around saying "today". It drops off the
  Household list, the kiosk and the screensaver once the day is over (the entry itself is kept).
- Photo screensaver: the blurred fill behind "fit" photos is back on every display. Light mode had
  switched it off.
- Streak freezes an adult gave or took back can now be deleted from the person's history, which
  also reverses the change to their freeze count. A freeze a chore already used cannot be deleted,
  and a freeze that came with an award is removed by removing the award.

### Changed
- Store is prizes only now. Games and Learning moved to a new **Play** item in the main menu (two
  tabs), and Awards moved to a tab on **Profiles** (People | Awards). Kid View keeps its Store, Play
  and Learn buttons. Old `/store?tab=games`, `learning` and `awards` links, and notifications that
  point at them, still land in the right place.
- The chores list is now collapsible by person. Your own list (and your Today group) starts open,
  everyone else's is closed with a count and a "waiting" badge. If none of the groups are yours,
  they all start open.
- On a profile, "Adjust tokens" and "Adjust streak freezes" are one "Give or take away" panel: pick
  tokens or streak freezes (with icons and current balances), pick give or take away, set the amount,
  add a reason, and see the before and after before pressing the button.
- The Store is redone with its own sub-nav: **Prizes**, **Quick passes** and **Prize pool** (the pool
  is for adults). Every prize is the same card whether or not it has a description, a location or a
  long name, and it works as a two-column grid on a phone. Each section has its own archive, shown
  a page at a time, with Revive and Delete. The Give or take away panel is hidden on profiles that have
  tokens turned off.
- Wishlist requests are front and center for adults: an amber panel and a count on the Prizes tab say
  how many are waiting. Declining a request no longer deletes it. Declined and approved requests stay in
  a **Wishlist history** (who asked, who answered, when), and a declined one can be revived into the
  waiting list or deleted for good. Kids see their own request history too.
- The Prize pool tab has a "How the prize pool works" guide: what it is, how a pool prize gets won,
  how weights set the odds, and ideas for what to put in one.
- Purchase history in a prize's or pass's detail window shows the latest 10, with a **Load more** button.
- Buttons, links, tabs and dropdowns show the hand cursor again (the new CSS base had dropped it), and disabled ones show the normal arrow.
- Prize and pass cards now share the same hover shade, and it follows dark themes instead of flashing light.
- Give or take away panel colors follow dark themes.
- Help text and hints that still pointed at "Store > Games" or "the Prizes tab" now point at Play > Games and Store > Prize pool.

### Added
- Wall display Help: a "?" button in the kiosk header opens a "How to use this screen" overlay with
  short cards (pick yourself, mark a chore done, Store, games, learn, rules, status, screensaver) that
  match whichever features that display has on, plus a QR code to the full online guide. It is drawn
  by the app itself, so the kiosk never leaves the page and it works without internet.
- Help & guide link in the account menu of the full app (opens the online guide in a new tab).
- Screensaver photo sources (Family Settings, Displays, Screensaver photos):
  - **Add photos from phones**: make a QR code for an album; anyone who scans it can send photos
    from a phone with no sign-in. Photos are shrunk on the phone and their location is removed.
    The code expires (1 hour to 14 days), can be turned off any time, and is capped at 300 uploads.
  - **Copy from Immich**: connect an Immich server with a read-only API key and keep an album in
    step (adds and removals follow within about half an hour). The key is stored encrypted and is
    never shown again. Roost HQ only reads from Immich.
  - **Photos from a folder**: copy pictures from a folder on the server (mount it with
    `SCREENSAVER_IMPORT_PATH`, see DEPLOY.md). Your originals are never changed.
  - Pictures that come from a source are kept in step with it, and an empty or unreachable source
    never wipes an album.
- Screensaver **layout editor** (Settings, Displays, Screensaver, Layout). Every item on the
  screensaver is now a widget you can place by dragging it around a live preview, resize, pin by any
  edge or corner, and switch on or off. The preview can be shown as wide, boxy or portrait, and
  "Start from" buttons set a corner or centered arrangement. Positions are saved as percentages, so
  one layout works on any screen shape, and a widget that would fall off a narrow screen is nudged
  back on.
- New screensaver widgets: **People** (each kid's chores done today and token balance, with switches
  for either; balances only appear for people with tokens on), **Tonight's dinner**, **Countdowns**,
  **Announcement**, a separate **Forecast**, a **Logo**, and a 24-hour clock option. They start hidden.
- **Event mode** for the photo slideshow: the photo list is checked every 10 seconds and a photo someone
  just added plays next instead of waiting for its place in the shuffle.
- Evening "mark your chores" reminder (off by default; turn it on in Settings, Features, Chores, and
  pick a time). Once a day, if chores are still open, each person gets a notification listing
  theirs, adults get one summary of who has what left, and kiosks show a banner with a chime.
  Nothing is sent when everything is marked, and people who are away or at the other house are
  skipped. "Show a test on the kiosks" previews the banner without notifying anyone.
- The kiosk calendar no longer plays the month slide animation when you page months (measured on a
  Pi 4: about 30% less raster work, half the paint work).
- Scrolling a profile on the kiosk is smooth on a Pi 4. The scrolling list now gets its own
  graphics layer, so the screen is drawn once instead of on every scroll step (measured: about
  98% less drawing work).
- Adults can mark a chore done after the fact when a kid forgot to tap it. A missed chore (up to
  14 days back) gets a **Mark done for them** button in the Chore history and in the calendar's day
  view, on the web and on the kiosk. It counts as done on time: full tokens, streak counted, the kid
  is told you did it, and the chore's change log records who. Where more than one person could have
  done it, you pick who first.
- Kiosk test panel (owner's wrench button) has a new **Debugging** tab: on/off switches for the
  performance readout and light mode (saved per device, with a reset to the kiosk link's own
  flags); connection status (last successful request, failed requests, live-update stream,
  latest API calls with timings, a connection test); errors and warnings from the page with
  kiosk tokens hidden; a list of slow moments the readout recorded; Pi health (CPU
  temperature, throttling, memory) when the optional logger script is running; buttons to
  refresh data, start the screensaver, reload, and clear caches and reload; and where the log
  files live. The optional logger is `deploy/kiosk-perf-log.py`.
- Kiosk tuning for slow screens: add `&perf=low` to a kiosk link for a light mode (no
  shadows, no looping animation, plain cross-fade screensaver with no blurred backdrop),
  and `&debug=1` for a corner readout of frame rate, slow frames, long tasks, memory and
  whether the GPU is real or software-rendered. The screensaver clock also now redraws
  once a minute instead of every second.
- Photo screensaver. Owners and family managers can upload photos into albums
  (Settings > Displays > Screensaver photos) and set each display to play them as a
  slideshow when it goes idle. Per display: which albums, how long each photo stays up
  (5 seconds to 10 minutes), the transition (fade, slide, slow zoom and pan, or none),
  whether to show the whole photo over a blurred copy of itself or fill the screen, and how
  much to darken the photo behind the clock. The clock, weather and today list can sit in
  any corner or the center, and each can be hidden. Without photos, the screensaver can use
  black, a solid color, or a still picture of your choosing as its background. Photos are
  shrunk in the browser before upload, which also removes location data from them, and are
  stored as files in a Docker volume (not the database), so they are not in the nightly
  database dump (see DEPLOY.md).
- The slideshow's shuffle is stable and unique per display. Two screens playing the same
  photos play them in different orders, and a photo you add (or remove) while a screen is
  running slots into that screen's order without reshuffling the rest. "Reshuffle this
  display" picks a new order. Also available: newest added first, and oldest photo first.
- Wall display: the signed-in person's token balance is now much larger and pinned at the
  top of their panel, together with the Rules, My stats and Status buttons, so they stay in
  view while scrolling down the chores. (They used to scroll away with the list.)
- The wall display has a volume and mute button next to the screensaver and full-screen
  buttons. It sets one volume for everything that display plays (chimes, game sounds,
  uploaded sounds and the Learning animal sounds), is remembered on that device only, and
  plays a short chime when you let go of the slider so you can judge the level.

### Changed
- The app and website now serve their own Space Grotesk font files instead of loading
  them from Google Fonts, so opening Roost HQ no longer contacts Google.

### Fixed
- A recurring chore a kid finished but nobody approved until later no longer disappears. The next day's
  occurrence used to be created only when an adult approved, so an unapproved daily chore left
  nothing for the next day while yesterday's sat pending. It is now created the moment the kid
  marks it done, and chores already stuck this way repair themselves within a minute.
- Owner Settings > App updates could say "Update available" right after an update, because
  it compared against the result of the last overnight check. It now re-checks whenever
  that result disagrees with what is running, and decides "newer" from the commit history
  (ancestry, then commit dates) instead of "different". Auto-install also no longer
  replaces a build that is already past the latest release. Needs the updater container
  rebuilt (`docker compose ... up -d --build updater`); until then it behaves as before.
- In Learning, a stray tap could throw away the Redemption Round bonus question: "Skip the
  bonus question" sat right under Submit and skipped instantly. Skipping (and "No thanks" on
  the offer screen) now takes two taps, the first one only asks "are you sure?", and the
  big, easy button is the one that keeps trying. "Let us go!" on the offer is now the large
  main button.
- The Learning animal sounds were wildly uneven: some (cat, sheep, donkey, cow) played about
  9 dB louder than the rest and eight clipped on playback, while a few were barely audible.
  Every clip is now levelled to the same comfortable volume with headroom, and the loud
  bursts are tamed so the animal is recognizable.
- Events on local (non-Google) calendars showed a "?" badge in the calendar. The badge is
  now hidden when an event has no owner.
- On a phone, the intro text above the subject tiles in Learning was squeezed into a
  narrow column beside the Monster Den and My Progress buttons. It now has the full width.

## 0.1.0 (2026-11-17)

First tagged release.

### Added
- Versioned database migrations. Existing installs (created before migrations
  existed) are adopted automatically on the first start after updating; no
  action needed.
- Every in-app update takes a database snapshot first
  (`backups/pre-update_*.sql.gz`, newest 5 kept) and only reports success once
  the server is healthy again.
- First-time setup requires a setup code printed in the server log.
- `scripts/gen-secrets.js` fills in `.env` secrets for a new install.
- CI: build, migration checks, boot test and secret scan on every push.

- Settings, Family: "Download my family data" exports everything the family entered as JSON.
- Home page shows a getting-started checklist for new families; phones and tablets get an
  "Add to Home Screen" prompt (with iPhone instructions).

### Fixed
- A brand-new instance showed every holiday three times (the default holiday list was
  seeded by three simultaneous requests).
- Removing an adult who had created rules, awards, calendars, grants and similar failed
  with a database error. Their work is now handed to another adult, and removing someone
  no longer deletes the chores they created or changes the balance of kids they credited.

### Security
- See [SECURITY.md](SECURITY.md). Fixed: kids could add adults through the
  Google member flow; family managers could take over the owner account;
  placeholder secrets were accepted at startup; kids could change locations;
  prize links and push endpoints were not validated; invite emails trusted the
  request's Origin header.
- Production no longer publishes the database, API or dev web ports on the
  host's network interfaces.
