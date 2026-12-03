# 🏴‍☠️ The Pirate Game

A website for the classic classroom **7×7 Pirate Game**. Every pirate secretly arranges the same 49 items on their own treasure map; each round a square (like `C4`) is called and everyone gets whatever *they* hid there. Rob, kill, swap and bank your way to the richest chest.

## Play modes

- **Online** – the host clicks *Create lobby* and gets a **6-letter code** (e.g. `KXQBRT`). Friends type the code on the home page (or open the invite link `/?code=KXQBRT`) to join. Up to 12 pirates per lobby, and the host can add bots.
- **Local** – everyone plays on one device. The game asks you to pass the device around whenever a player has to place their map, pick a target, or choose a square, so nobody peeks. You can add computer pirates too.

## Secret chests

Nobody can see anyone else's cash, bank, Shields or Mirrors, or which item they got, until the game ends. Private events (finding gold, Bank, Double, Bomb, Skull, picking up a Shield or Mirror) only appear in your own log, marked 🔒. Attacks are announced to everyone: Robs, Kills, Swaps and Presents, plus any Shield or Mirror that stops one. The amounts involved are only told to the pirates concerned. At the end, everything is revealed. Bots play by the same rules and can't peek either.

## Moderated chat

Online lobbies have a crew chat. Every message is checked on the server before anyone else sees it: offensive words are **blurred out**, while the rest of the message is still shown. The hidden words never reach the other players' browsers; they only get a blurred placeholder of the same length.

The filter catches common ways of getting around it: l33t-speak (`sh1t`, `@$$`), stretched letters (`fuuuck`), symbols inside a word (`f.u.c.k`, `f*ck`), spaced-out letters (`f u c k`), split words (`fu ck`), and words glued together. It also checks player names, limits messages to 200 characters, and stops anyone sending more than 5 messages in 8 seconds. To change which words are blocked, edit the lists in `server/moderation.js`.

## The items (49 squares)

| Item | Count | Effect |
| --- | --- | --- |
| 💰 5000 / 3000 | 1 / 2 | Add gold to your cash |
| 🪙 1000 / 200 | 10 / 25 | Add gold to your cash |
| 🗡️ Rob | 1 | Steal all of a chosen player's cash |
| ⚔️ Kill | 1 | Wipe out a chosen player's cash |
| 🎁 Present | 1 | Give a chosen player 1000 |
| 🔄 Swap | 1 | Swap cash with a chosen player |
| 🧭 Choose Next | 1 | You pick the next square |
| 🛡️ Shield | 1 | Blocks the next Rob/Kill/Swap aimed at you |
| 🪞 Mirror | 1 | Reflects the next Rob/Kill back at the attacker |
| 💣 Bomb | 1 | Lose all your cash |
| 💀 Skull & Crossbones | 1 | Lose half your cash |
| ✨ Double | 1 | Double your cash |
| 🏦 Bank | 1 | Move your cash to the bank, where it is safe |

Score = cash + bank. Attacks resolve in the order Presents → Swaps → Robs → Kills. Shields and Mirrors are used automatically (Mirror first). If a player is too slow to choose a target (25s) or a square (20s), one is picked for them. If they disconnect, their turns are played automatically until they come back.

## Deploying to Vercel

The site is a static `public/` folder plus one serverless function, `api/index.js`. Online lobbies are stored in Redis, because serverless functions don't keep anything in memory between requests:

1. Import the repository in Vercel (no build settings needed; `vercel.json` covers it).
2. In the project, open **Storage → Create / Connect → Upstash for Redis** (free tier is fine) and connect it. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Redeploy.

Without Redis it still runs, but lobbies are kept in memory and can disappear when Vercel starts a new server instance.

## Running it locally

Requires Node.js 18+.

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. Set `PORT` to use another port. Anyone on the same network can join via `http://<your-computer's-IP>:3000`. Locally, lobbies are kept in memory unless the Redis variables above are set.

```bash
npm test
```

## Project layout

```
public/game.js        rules engine (used by the server and by local play in the browser)
public/               the website (index.html, style.css, app.js)
api/index.js          Vercel serverless function: POST /api
server/api.js         the API: create/join by 6-letter code, actions, polling
server/lobby.js       lobby rules, timers worked out from timestamps
server/store.js       Redis (Upstash) or in-memory storage
server/moderation.js  chat & name filter
server/index.js       local server for `npm start`
test/                 engine, moderation and end-to-end lobby tests
```
