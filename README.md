# 🎄 Muselet ✉️

**A tiny personal agent that lives on your Sprite — she remembers, plans,
drafts, and never acts without your OK.**

Muselet is built for **Fly.io Hack-mas 2026** (Dec 26 – Jan 1): build a
personal agent on a Sprite that uses at least one Sprites connector. She is
exactly that — a small, chat-first personal agent living on a Fly Sprite,
ringing in the new year with your resolutions, birthdays, tasks, and plans
actually remembered. Her journal archives to **GitHub through a Sprites
connector**, so your keys never touch the Sprite.

She is a **brand-new agent for anyone**: first run is an empty notebook and
an onboarding chat ("Hi, I am Muselet — I do not know you yet: what is your
name?"). No built-in person, no borrowed life. A clearly labeled fictional
demo dataset can be loaded explicitly ("Load demo data" button) to see her
work; "Start fresh" empties her again.

> Note: this folder is still named `stallkeeper` locally from an earlier
> concept; the app is Muselet everywhere, and the Sprite will be recreated
> as `muselet`.

## What she does

- **Long-term memory** — "Remember: my nephew turns five in January and
  loves dinosaurs", "I prefer morning flights", "Sara is allergic to
  peanuts". Stored in persistent JSON with categories
  (fact / preference / person / promise / task / note), recalled by
  keyword/semantic-ish scoring, shown in the memory panel, forgettable on
  request ("Forget about coffee" — and the forgetting is journaled).
- **Tasks & reminders** — add/list/complete tasks with due dates,
  "What's on my plate tomorrow?", overdue flags.
- **Planning** — "Plan my tomorrow" builds a simple day plan from open
  tasks (overdue first) plus remembered preferences.
- **Drafting with an approval gate** — "Draft a birthday message for my
  nephew" uses memory context (dinosaurs, obviously); "Draft an honest
  delay note to Sara" owns the delay instead of going quiet. Every draft
  sits behind **Approve / Edit / Reject**; approving only logs it to the
  journal. She never sends anything herself.
- **Rules she obeys** — do-not-contact and ask-first rules per person are
  enforced and explained when they block a draft ("No draft. Your own rule
  stops me…"). Dedupe: no second same-kind draft to the same person on the
  same day unless you force it.
- **Journal archive** — the weekly journal (memories, tasks, approved
  drafts) exports locally and archives to GitHub via the Sprites connector
  (`GITHUB_GATEWAY_URL` + `GITHUB_REPO`), Box fallback, with an honest
  `archivedTo` result. Success is never faked.
- **General-knowledge chat** — free-form questions go to the model
  connector with a system prompt plus relevant memories and open tasks as
  context. The connected brain is the Fly **Google Gemini** connector
  (native `POST {gateway}/v1beta/models/{MODEL_NAME}:generateContent`,
  default model `gemini-flash-latest`); OpenAI-compatible connectors
  (`POST {gateway}/chat/completions`) also work — the style is detected
  from the gateway URL and can be forced with `MODEL_API_STYLE`. Without
  a model connector she says so honestly and never fakes a knowledge
  answer; local intents still work fully.
- **Connectors & tools panel** — GitHub, Model, Box, Pinecone, Deepgram
  with live status, plus the tool actions she can take (memory, tasks,
  planning, draft + approval, journal archive). Chat replies carry small
  "Used: …" tool-use notes.
- **Voice** — English (`en-US`) speech in/out in the browser; Deepgram
  connector path on the Sprite.

**Honest brain note:** memory/tasks/planning/drafting demo paths run on a
deterministic local brain (`lib/agent.js`). General-knowledge chat and
draft polishing use the model connector (`MODEL_GATEWAY_URL` +
`MODEL_NAME`); on any failure she falls back honestly. She never fakes an
AI answer.

The UI is deliberately tacky-cute (sealed-letter notebook + Hack-mas
Christmas lights) for the Ugliest Sweater angle, while staying demo-clear.
Everything user-facing is in English.

## Run locally

Zero dependencies, Node ≥ 18:

```bash
cd ~/workspace/projects/stallkeeper   # folder name predates Muselet
node server.js
# → http://localhost:8080   (PORT=3000 node server.js to override)
node --test
```

State persists in `data/store.json`, starting **empty** (onboarding state).
`POST /api/demo` / "Load demo data" loads the labeled fictional demo set;
`POST /api/reset` / "Start fresh" empties her again. Journal exports land
in `exports/journal-YYYY-MM-DD.md`.

## Connectors

| Piece | Local (always works) | On the Sprite (connector) |
| --- | --- | --- |
| Journal archive | markdown file in `exports/` | **GitHub connector** via `GITHUB_GATEWAY_URL` + `GITHUB_REPO` (Contents API: GET sha, then PUT base64 to `journal/journal-YYYY-MM-DD.md`); Box via `BOX_GATEWAY_URL` is the fallback |
| Connector proof | `GET /api/github/status` returns a local-fallback note | Same endpoint fetches repo metadata (`full_name`, `default_branch`, `pushed_at`) through the gateway |
| Memory recall | `lib/memory.js` keyword/synonym scoring | Pinecone connector via `PINECONE_GATEWAY_URL` |
| Voice | Browser Web Speech API (`en-US`) | Deepgram connector via `DEEPGRAM_GATEWAY_URL` (`POST /api/voice/transcribe`) |
| Brain | Deterministic intents in `lib/agent.js` | **Gemini connector** via `MODEL_GATEWAY_URL` (native `generateContent`, `gemini-flash-latest`) answers general questions + polishes drafts; OpenAI-compatible gateways work too |

No credentials in code or on the Sprite: the GitHub OAuth token (and every
other key) lives in Fly's connector gateway; the app only reads gateway
base URLs from env. Gateway calls have a 2.5s timeout (30s for model
generation) and fall back
gracefully; the connector panel shows `gateway configured` vs
`local fallback` per connector, plus live GitHub repo status.

Env vars (set on the Sprite `http` service, alongside `PORT=8080`):

```
GITHUB_GATEWAY_URL=<gateway_base_url from sprite-env connectors find api.github.com>
GITHUB_REPO=<owner>/<repo>          # journal repo, must already exist
PINECONE_GATEWAY_URL=               # optional
BOX_GATEWAY_URL=                    # optional fallback archive
DEEPGRAM_GATEWAY_URL=               # optional voice
MODEL_GATEWAY_URL=http://sprite.internal/v1/gateway/gemini/<connection-id>
MODEL_NAME=gemini-flash-latest       # default when unset (Gemini style)
MODEL_API_STYLE=                    # optional override: gemini | openai
                                    # (default: gemini if the gateway URL
                                    #  contains /gateway/gemini/, else openai)
```

## Deploy on a Fly Sprite

> Verify flags against current Fly docs (`flyctl sprites --help`) before
> running; Sprites is new and moving fast.

1. Install `flyctl`, log in (`flyctl auth login`).
2. Create the Sprite: `flyctl sprites create muselet --skip-console`.
3. Copy this folder onto the Sprite:
   `flyctl sprites file push -s muselet -r -p ./stallkeeper /home/sprite/`
   (files land in `/home/sprite/`; move them into `~/muselet/`).
4. Register the web service:
   `flyctl sprites services register -s muselet http --port 8080 --cwd /home/sprite/muselet -e PORT=8080 -- node server.js`
5. Connect GitHub: Fly dashboard → Sprites → Connectors → Add connector →
   GitHub (OAuth, scopes `repo` + `read:org`); grant the `muselet` Sprite
   access. Inside the Sprite, `sprite-env connectors find api.github.com`
   gives the `gateway_base_url`.
6. Connect Gemini (her brain): Fly dashboard → Sprites → Connectors →
   Add connector → Google Gemini; paste a Gemini API key from Google AI
   Studio into the dashboard (never into the Sprite), name prefix
   `muselet`. Inside the Sprite, `sprite-env connectors list` shows the
   Gemini connection's `gateway_base_url`
   (`http://sprite.internal/v1/gateway/gemini/<id>`).
7. Re-register the service with `-e GITHUB_GATEWAY_URL=<gateway_base_url>
   -e GITHUB_REPO=<owner>/<repo>
   -e MODEL_GATEWAY_URL=<gemini gateway_base_url>
   -e MODEL_NAME=gemini-flash-latest` added, then verify
   `curl localhost:8080/api/github/status` returns `ok: true` and ask her
   a general question in chat.
8. Make the Sprite URL public for the demo and run the demo script once.

## 45-second demo script

1. (0–8s) "This is Muselet — a tiny personal agent living on my Fly
   Sprite for Hack-mas. She remembers, plans, drafts, and never acts
   without my OK." Show chat + memory/tasks/connector panels (GitHub live).
2. (8–18s) Tap: *"Remember: my nephew turns five in January and loves
   dinosaurs"* → sealed in memory. Then *"What's on my plate tomorrow?"*
   → overdue camera task flagged, gift due tomorrow.
3. (18–28s) *"Plan my tomorrow"* → day plan from tasks + remembered
   preferences. "Nothing booked, nothing sent — a plan, waiting for my OK."
4. (28–38s) *"Draft a birthday message for my nephew"* → draft uses the
   dinosaur memory, sits behind the approval gate. Edit a word, Approve —
   logged to the journal, not sent. Bonus beat if time: *"Draft a message
   to Uncle Ray"* → blocked by your own do-not-contact rule, explained.
5. (38–45s) Archive the journal → show it landing in GitHub through the
   Sprites connector: "Zero credentials on the Sprite — the GitHub token
   lives in Fly's gateway, and her journal just committed itself."

## Submission

Deadline: **before midnight PST, Friday 1 Jan 2027 = Saturday 2 Jan 2027,
15:00 WIB**.

Suggested submission description:

> Muselet is a brand-new tiny personal agent that lives on a Fly Sprite,
> built for Hack-mas. She starts knowing nobody, learns your name, people,
> preferences, and New Year resolutions, tracks your tasks, plans your
> day, answers general questions through a model connector, and drafts
> messages behind a human approval gate — she never acts without your OK.
> Her journal archives to GitHub through a Sprites connector, so your keys
> never touch the Sprite.

Checklist:

- [ ] Sprite `muselet` created; app running; URL public for the demo.
- [ ] GitHub connector connected, granted to the Sprite,
      `GITHUB_GATEWAY_URL` + `GITHUB_REPO` set, `/api/github/status` ok,
      one journal archive verified in the repo.
- [ ] Demo data checked (fictional names; nothing personal).
- [ ] Demo posted on X (or Bluesky/LinkedIn/Reddit), tag `@flydotio`.
- [ ] Code pushed to a public repo; link ready.
- [ ] Submit form: code link + demo link + description, before deadline.
- [ ] Screenshot the submission confirmation.

## File map

```
server.js            zero-dependency HTTP server + API routes
lib/seed.js          empty fresh-start seed + labeled fictional demo data
lib/store.js         JSON persistence (data/store.json)
lib/memory.js        local recall scoring, people/rules, task states
lib/agent.js         intents: remember/recall/forget, tasks, plan, draft
                     approval gate, dedupe, journal
lib/connectors.js    Sprites connector gateway adapters + local fallback
public/              tacky-cute notebook UI (HTML/CSS/JS, Web Speech voice)
test/                node --test suite (incl. GitHub connector tests)
data/store.json      persisted state (created on first run)
exports/             exported journal markdown (created on export)
```
