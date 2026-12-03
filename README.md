# Christmas Gift List

A festive, mobile-friendly shared gift list for two, styled like a printable
"FOR ___" gift sheet in Christmas red and green. No accounts, no build step.

**Live site:** https://deeabrajano.github.io/gift-list/ (once GitHub Pages is enabled, see below)

## Pages

- **Board** — categories of numbered gifts, pre-filled with **Soap Bottles #1–#50**
  (₱3,500 total budget, about ₱70 each) and **Gingerbread House #1–#3**. Each category
  shows progress (e.g. 12/50 bought) and budget vs spent. Budgets, names and default dates
  are editable by tapping the category's "FOR" tab, which also has a quick "mark the next N
  as bought" action. You can add cards or whole new categories.
- **For Family** — personalized gifts. Each person gets their own "FOR ___" box with
  Store / Gift / ₱ rows and a total.

Each page has two views:

- **List**: dotted rows with a round tick on the right. Tapping the tick cycles
  To buy → Bought → Wrapped → Given (with Undo). Tapping a row opens it for editing.
- **Kanban**: To buy / Bought / Wrapped / Given columns. Drag cards between columns with a
  mouse; on phones, pick a column at the top and tap a card to move it.

Buy-by dates that are overdue are filled red; ones due within 3 days have a red outline.
Dates use Manila time (Asia/Manila). Every card records who added it and who last moved it.
The page checks for the other person's changes every 5 seconds.

## Sharing

Open your list link and tap **Share link**. The link looks like
`https://deeabrajano.github.io/gift-list/#list=xmas-<32 random characters>`; anyone with it
can view and edit, so keep it between the two of you.

## Tech

- `index.html`, `styles.css`, `app.js` — plain HTML/CSS/JS served by GitHub Pages from the
  `gh-pages` branch. Fonts: Poppins with a Great Vibes script accent.
- Data is one JSON document per list on [textdb.dev](https://textdb.dev), a free,
  no-signup key/value store; the list ID in the URL is the key. Each change re-reads the
  latest copy right before saving so simultaneous edits don't overwrite each other.
  Lists from the first version are upgraded automatically the first time they're opened.

## Enable GitHub Pages (one time)

Settings → Pages → Build and deployment → Source: **Deploy from a branch** → Branch:
**gh-pages**, folder **/ (root)** → Save.

## Run locally

```bash
python3 -m http.server 8080
# open http://localhost:8080
```
