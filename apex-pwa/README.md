# APEX PWA

Progressive web app prototype for APEX: skill-based sports matchmaking.
Plain HTML/CSS/JS (ES modules), no build step, no dependencies.

## Run it
Service workers need `http://localhost` or HTTPS, so don't open `index.html` by double-click.

```bash
cd apex-pwa
python3 -m http.server 8080      # or: npx serve .
```
Open http://localhost:8080. In Chrome DevTools → Application you can check the manifest, service worker, and "Install".

## Structure
```
index.html              app shell
manifest.webmanifest    name, icons, theme (installability)
sw.js                   offline caching (bump CACHE_VERSION on every change)
offline.html            fallback page
css/styles.css          mobile-first styles, brand colours in :root
js/app.js               views + routing (#/ #/match #/board #/profile), install prompt
js/matching.js          match score (skill 50 / distance 30 / schedule 20) + Elo rating
js/data.js              sports, skill levels, places, times, mock players
js/storage.js           localStorage wrapper
icons/                  192, 512, maskable, apple-touch, favicon
assets/logo.png         APEX logo
docs/project-brief.md   summary of the pitch deck
```

## What works now
Onboarding → Match wizard (Sport, Skill, Place, Time) → ranked opponents → challenge → record win/loss → Elo update → leaderboard & history. Everything is stored on-device.

## Next steps (suggested)
1. Real accounts + backend (opponents are mocked in `data.js`)
2. Geolocation and a real places/turf directory
3. Opponent confirmation, chat, and availability calendar
4. Push notifications for match requests
5. Replace the placeholder icons with proper square artwork (current ones are cropped from the logo)
6. Turf listings and ₹50 pairing payment (revenue plan)

## Deploy
Any static host with HTTPS works (GitHub Pages, Netlify, Vercel, Cloudflare Pages). Paths are relative, so it also works from a sub-folder.
