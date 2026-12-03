# Our Christmas Gift List 🎁

A small, festive, mobile-friendly shared gift list for two. No accounts, no build step.

**Live site:** https://deeabrajano.github.io/gift-list/

## How it works

- Open the site and tap **Start a new shared list**. You get a private link like
  `https://deeabrajano.github.io/gift-list/#list=xmas-<32 random characters>`.
- Tap **Share 🔗** and send that link to your partner. Anyone with the link can view and
  edit, so keep it between the two of you.
- Each person types their name once (stored only on their device) so the list shows who
  added and who bought each gift.
- Add people, gift ideas, budget / actual price, notes, a **buy-by** date and a **give**
  date (Christmas Eve, Christmas Day, New Year's Eve or a custom date). Dates set on a
  person apply to all their gifts unless a gift has its own.
- Overdue buy-by dates are red, ones due within 3 days are gold, and everything is sorted
  by the soonest deadline. Dates are calculated in Manila time (Asia/Manila).
- Tick the circle to cross a gift off, then mark it **Wrapped** / **Given**.
- The list refreshes itself every few seconds, so changes from the other person appear
  without reloading.

## Tech

- `index.html`, `styles.css`, `app.js` — plain HTML/CSS/JS, hosted on GitHub Pages
  (the `gh-pages` branch).
- Data is stored server-side as one JSON document per list on
  [textdb.dev](https://textdb.dev), a free, no-signup key/value store. The list ID in the
  URL is the key. Every change re-reads the latest copy right before saving, so two people
  editing at the same time don't overwrite each other's changes.

## Run locally

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

## Deploy changes

Copy the three files (plus `.nojekyll`) to the `gh-pages` branch and push; GitHub Pages
serves that branch.
