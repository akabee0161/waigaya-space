# waigaya.space

A web app where people at an event can send comments and emoji reactions to each other live. There is no sign-up; participants join with a six-character code from the host. All data is deleted automatically 72 hours after the event is created.

*[日本語の README](README.md)*

▶ [Try it](https://waigaya.space) (PC or phone; no sign-up; in Japanese)

<img src="docs/images/top.png" width="560" alt="The start screen, where you enter the code">

## Features

- **Comments:** a comment shows up on every screen in the room, and can include an image
- **Reactions:** add or remove 👍 ❤️ 😂 😮 👏 on any comment
- **Save as CSV:** download the list of comments
- **Data is deleted automatically:** 72 hours after an event is created, all of its comments, names, images, and reactions are deleted. They cannot be restored. Save the comments you want to keep as CSV before then (images are not included).

## Usage

1. The host presses 「新しいイベントを作成」 (create an event) and shares the code
2. Participants enter the code, then send their name and comments
3. Use 「☺+」 on a comment to react to it

## How it's built

```mermaid
flowchart LR
  U["Browser"] --> S["Screen<br>(static files)"]
  U --> W["Worker<br>(entry point)"]
  W --> R["One room per event<br>(Durable Object)"]
  W --> K["Images<br>(Workers KV)"]
```

- **No surprise bills:** it runs on Cloudflare's free plan. If usage goes over the limit, it stops automatically. It can be used again from 9 a.m. Japan time the next morning.
- **One person's overuse does not stop everything:** there are limits on posts, concurrent connections, images, and more. The values are in [`shared/limits.ts`](shared/limits.ts).
- **A hundred people in one venue are not locked out:** everyone on the venue's Wi-Fi seems to have the same IP address, so posts are counted per connection, not per IP address
- **Each event stands alone:** one Durable Object handles one event, storing its comments and sending them to everyone from a single place

## Development

Written in TypeScript and React. You need Node.js 22 (22.19 or later), 24, or 26 or later. Development and tests run entirely on your own computer, with no Cloudflare account (data stays on your computer too).

```bash
npm ci
npm run build        # first time only: the Worker serves the built screen
npm run dev:worker   # first terminal: the API
npm run dev          # second terminal: the screen, at http://localhost:5173
npm test             # tests for the limits, 100 people at once, and more
```

| Path | Contents |
|---|---|
| `frontend/` | The screen |
| `worker/` | The API and the room for each event |
| `shared/` | Limits, and the protocol between the screen and the API |

It is published by starting GitHub Actions by hand.

## Documentation (in Japanese)

- [`docs/setup.md`](docs/setup.md): first-time setup on Cloudflare, publishing, rate limiting, and the full list of limits
- [`CLAUDE.md`](CLAUDE.md): the rules Claude follows
