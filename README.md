# Wortopia

The code behind [wortopia.de](https://wortopia.de), a German word game in real
time: everyone plays the same 4×4 or 5×5 letter board at once, finds as many
words as they can before the round ends, and compares scores in the chat and
the leaderboard afterwards.

The word list is not part of this repository. It is maintained by
[spielwoerter.de](https://spielwoerter.de) and synced from there; words that
players propose in the game are passed on to spielwoerter.de for review.

## Stack

- **React Router v7** (framework mode, SSR) on a custom **Express** server
- **WebSockets** for the live game and chat (`lib/gameWsServer.ts`)
- **SQLite** via `better-sqlite3`
- **TypeScript** throughout; `server.js` stays plain JS so `node server.js` works

## Running it locally

```bash
npm install
npm run dev
```

Open [http://localhost:3005/4](http://localhost:3005/4). The database is
created in `data/app.db` on first start. It starts with no words, so the game
has nothing to score until the word list has synced from spielwoerter.de.

| Script | Description |
|---|---|
| `npm run dev` | Dev server (Vite HMR + Express) |
| `npm run build` | Production build |
| `npm run start` | Run the production server |
| `npm run typecheck` | Route types + type check |
| `npm test` | Every test suite (CI runs this before each deploy) |
| `npm run test:browser` | Plays real rounds in a browser (CI runs this on pull requests) |

Tests live in `test/` and run with plain Node, each against its own throwaway
database, e.g. `node test/game_test.mjs`. `npm test` runs them all except
`ws_test.mjs`, a smoke test that needs `npm run dev` running.

The browser tests in `test/browser/` start the production build on a temporary
database, with a game clock that only moves when a test moves it. They need
`npm run build` and, once, `npx playwright install chromium`.

### Settings

Settings come from the environment, or from `.env`, `.env.local` and
`.env.production.local` (all gitignored). In development the secrets fall back
to fixed values, so `npm run dev` starts with no configuration; production
refuses to start without them. Login codes need Mailgun to arrive, so without
it you can play as a guest but not sign in. Backups and passing proposals on
to spielwoerter.de only happen with `NODE_ENV=production`.

| Variable | Used for |
|---|---|
| `COOKIE_SECRET`, `GUEST_TOKEN_SECRET`, `VERIFY_TOKEN_SECRET` | Signing sessions, guest tokens and login codes. Random strings in production |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_FROM` | Sending login codes |
| `SITE_URL` | Links in emails |
| `SPIELWOERTER_API_KEY` | Passing word proposals on to spielwoerter.de |
| `GCS_BACKUP_CREDENTIALS`, `GCS_BACKUP_BUCKET` | Nightly database backup to Google Cloud Storage (production only) |
| `DATABASE_PATH` | Database file, default `data/app.db` |

Boards are derived from a secret that the server makes on its first start and
keeps in `board-secret`, next to the database. There is nothing to configure.
Development and tests use a fixed one instead, so their boards are repeatable.

A board with fewer than 30 words is dealt again, up to four times. The result is
stored, so a round keeps its board through restarts and word syncs.

## Deployment

Pushing to `main` deploys (`.github/workflows/deploy.yml`). `deploy.sh` uploads
the code, sends `.env.production.local`, made from the repository's Actions
secrets and variables, and asks the server for a release: it builds the app,
copies it to `/var/www/<NAME>` (see `app.config`), restarts it in pm2 and checks
that it answers.

The deploy key can do only that, for this app only. Nothing from this repository
runs as root on the server, and the build sees neither the live data nor the
secrets, so it must not need them.

The server and its host key come from the Actions variables `DEPLOY_HOST` and
`DEPLOY_KNOWN_HOSTS`; nothing about the server is hardcoded here.

**The app does not run as root.** pm2 starts it as its own system user, named
after `NAME` (pm2 `uid`/`gid`). The server
creates that user and sets ownership on every deploy:

| What | Owner and mode | The app can |
|---|---|---|
| code, `node_modules`, `build` | `root:root` | read |
| `data/` (`app.db` and its WAL) | app user, `700` | read and write |
| `.env*` | `root:<app user>` `640` | read |

The deploy fails if the app is not running as that user afterwards, or does not
answer on its port. Anything the app needs to write goes under `data/`. To run
a script against the live database on the server, run it as the app user, not
root: `runuser -u <app user> -- env HOME="$PWD/data" NODE_ENV=production <command>`.
`lib/db.ts` refuses root whenever the folder holding the database belongs to
another user.

## Contributing

Issues and pull requests are welcome. Pull requests from forks run no
workflows with secrets, so nothing you push can reach the server; a maintainer
reviews and merges.

Contact: [mail@computerthings.uk](mailto:mail@computerthings.uk)

## License

[MIT](LICENSE)
