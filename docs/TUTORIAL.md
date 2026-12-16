# Tutorial: canary decoys on your own domain

Everything here uses `example.com`. Use your own domain, and invent your own names: placeholders copied from a public kit are names an attacker could learn to skip.

Quick path: `npm run decoys:setup`. This page explains what each step does and how to extend it.

## The design in one minute
| Piece | What it does |
|---|---|
| **Decoy file** | A believable file on your computer (`~/Documents/Finance/bank-and-tax-logins.txt`, an old `.env`) holding one link. |
| **Random path** | Each link is `https://files.example.com/<word>/<14 random characters>/<word>`. Only someone who read the file can know it. |
| **Worker** | One Cloudflare Worker on `files.example.com`. GET, HEAD and POST match the configured hostname and case-sensitive path as exposed by Cloudflare. A match returns 200 (a sign-in page for GET and POST) and queues an alert. A different trailing slash, a non-empty query, another path or another method returns 404. Someone who has the URL can tell a match from a miss. |
| **ntfy** | Pushes the alert to your phone: which decoy, which file, the time, the visitor's IP, country and browser. |
| **Canarytokens backup** | Optional but recommended: a canarytokens.org web token whose URL the Worker requests only if ntfy failed, so you still get an email. |

Why random paths, always: scanners try thousands of common names and paths against every domain, and certificate-transparency (CT) logs publish the hostname of every HTTPS site, including `files.example.com`. The hostname is therefore public. A path like `/admin` would be found; `/nas/k7m2qd9x4t1vbn/login` will not. `npm run validate` refuses a decoy path without a random segment.

## Before you start
See the prerequisites in the README. Pick an unused subdomain that fits your domain and avoid reusing the examples. The first-run wizard suggests a random label. Accept it or enter your own. The DNS check warns about existing records before deploy. Use a spare subdomain because the Worker answers every path on its host.

## The wizard, step by step
`npm run decoys:setup` (add `-- --dry-run` to preview).

**First run.** With no `household/` folder the wizard asks for your domain and email, offers to open canarytokens.org so you can create the backup web token (paste its URL, or press Enter to skip), then writes `household/` (git-ignored): `household.yaml`, `worker.json` (the decoys), `tokens.json` (the registry) and the decoy file texts. Paths and the ntfy topic are random per run.

**Choose your own file locations.** The wizard starts with three sample locations (`~/Documents/Finance/bank-and-tax-logins.txt`, `~/Downloads/prod-db-dump-2023/.env`, `~/Documents/crypto/wallet-seed-backup.txt`). They are public in this kit, so don't keep them: press Ctrl-C after the first run, change each `file` in `household/worker.json` and the matching `path` and memo in `household/tokens.json` to somewhere that fits your own computer, then run `npm run decoys:setup` again. `npm run validate` checks the two files agree. The same goes for every example path in these docs.

1. **Check the config.** Runs `npm run validate`. Then it copies your private ntfy topic to the clipboard: in the ntfy app, **Subscribe to topic** and paste it. Anyone who knows the topic can read your alerts; keep it secret.
2. **Place the decoys** on this computer with `scripts/place-unix.sh`: a preview first, then for real on Enter. Unix placement creates files exclusively with mode 0600. Keep artifacts under `household/artifacts/` and destinations under your home directory. An existing file is left alone. Other computers: put this kit on them and run `scripts/place-unix.sh` (or `place-windows.ps1`) with the same `household/` folder, or copy the decoy text from `household/artifacts/` by hand.
3. **Create a short-lived Cloudflare token.** The page pre-fills **Account > Workers Scripts > Edit** for your account. Add **Zone > Workers Routes > Edit** and **Zone > DNS > Read**, scoped to your decoy zone only. Routes Edit covers Custom Domain deployment. DNS Read lets the wizard look up the zone and check for DNS collisions. Set expiry to tomorrow, review the scopes, then create and copy the token. [Workers permissions](https://developers.cloudflare.com/workers/authorization/workers/) · [List Zones](https://developers.cloudflare.com/api/zones/methods/list/) · [List DNS Records](https://developers.cloudflare.com/api/dns/records/methods/list/)
4. **Paste the tokens and deploy.** Paste the Cloudflare token and the optional ntfy token at hidden prompts. Use an HTTPS ntfy server and verify the server shown before pasting. The wizard probes account and zone reads before upload. It stops at an existing Worker, DNS record or Custom Domain that it cannot verify belongs to this setup. Review the named resources in the dashboard before explicitly confirming any replacement. Wrangler uploads the configuration and secrets together and checks the public hostname without opening a decoy link.
5. **Self-test.** The wizard copies each decoy URL in turn. Open it **once on your phone, on mobile data**. You should see a sign-in page and the phone should buzz within seconds, naming that decoy. Then try `https://files.example.com/` and `/robots.txt`: a 404, no alert. Repeat hits from the same IP and path are usually suppressed for ten minutes after delivery. Default deduplication is local to a Cloudflare data centre and simultaneous requests can race.
6. **Delete the Cloudflare token** (My Profile > API Tokens). It would expire anyway; delete it.

If you interrupt after creating a token, delete it. If deployment had already started, check the Worker and Custom Domain in Cloudflare before retrying.

### Resuming
| Command | When |
|---|---|
| `-- --from token` | You already have a valid Cloudflare token (for example the deploy failed after you pasted it): skip to the paste step. |
| `-- --from redeploy` | You changed `worker.json` (new decoy, new path) or the token is gone: makes a **fresh** token, then deploys. |
| `-- --from place` / `selftest` / `cleanup` | Start at that step. |
| `-- --logs` | Stream the Worker's delivery messages (needs a token): see `alert ... delivered` or `ALERT FAILED`. |

### Why an ntfy account token
The free public server `ntfy.sh` limits anonymous publishers **per IP address**, and Cloudflare Workers share their outgoing IPs with many other Workers. Strangers can use up the anonymous quota and your alert is refused (HTTP 429). So the Worker authenticates:

1. Open https://ntfy.sh in a browser, **Sign up** (free), open the web app.
2. **Account > Access tokens > Create access token**, copy it (starts with `tk_`).
3. Paste it at the wizard's second hidden prompt.

Free-tier caveat: ntfy counts a logged-in publisher per account only when the account has a **tier**, and new free accounts may have none, in which case limits can still be counted per IP. The wizard asks ntfy and tells you what it found. An authenticated publish refuses redirects. If you do see HTTP 429 even with a token, rely on the canarytokens backup, a paid ntfy plan, or self-hosted ntfy. A token works on any topic; reserving the topic (a paid feature) additionally stops others publishing to it.

Press Enter to omit a token from this upload. Wrangler preserves an existing ntfy secret. A fresh Worker publishes anonymously when the token is omitted.

## Add or change decoys
1. To replace a placed Unix decoy, preview removal with `scripts/place-unix.sh --remove --dry-run --id decoy-001`. Remove `--dry-run` only after checking the target. The script removes the file only while it still matches the old artifact. Leave unrelated files alone.
2. Update the decoy in `household/worker.json` and its registry entry in `household/tokens.json`. Keep the ID and make the device, file location and full URL agree. Use `node scripts/names.ts` for a fresh random path segment. Regenerate the artifact with the new URL before placing it. The placement script reads the registry and artifact directly.
3. Run `npm run validate`, preview with `scripts/place-unix.sh --dry-run --id decoy-001`, then place it by removing `--dry-run`. Replace the example ID with your decoy’s ID.
4. Run `npm run decoys:setup -- --from redeploy`. At self-test, open the link from the placed file once and confirm it triggers the expected alert. Use mobile data when testing on a phone.

For a first upgrade of an existing deployment, redeploy before rotating any names or paths so the wizard can recognise its legacy settings. It records an ownership ID for future updates.

Optional per decoy: `fallback_url`, the canarytokens backup. Use one web token for all decoys: the Worker appends the decoy id to the browser string it forwards, and canarytokens shows it, so the alert still names the decoy.

## Keep the email backup
The Worker uses the canarytokens URL only when ntfy (and Worker email, if enabled) failed. Keep it set: it is the one route that does not depend on ntfy. Create it at https://canarytokens.org/nest/ ("Web bug / URL", your email).

## Optional extras
- **Fake cloud keys** (an `aws-keys` canarytoken) fire when someone *uses* them, and need no domain. Mint them on canarytokens.org with your email (and a webhook `https://ntfy.sh/<topic>?tpl=1&...`; see `skills/canary-setup/references/alert-sink.md`). This webhook is sent by canarytokens, anonymously, so it can be rate-limited and cannot carry your ntfy token; the email still arrives. The Claude skill does this interview for you.
- **Email from the Worker** (off by default): enable Cloudflare Email Routing on your domain, verify your address, add `email_from` (an address on the domain) to `worker.json`, supply a scoped `CLOUDFLARE_API_TOKEN` in the process environment, then deploy with `npm run decoys:deploy -- --email`. Supply `NTFY_TOKEN` in the process environment if setting it for the first time.
- **Windows PC (experimental):** run the wizard on a Mac or Linux machine (or WSL) for the Worker, then place the decoys on Windows with `scripts\place-windows.ps1 -DryRun` first. Registry placement imports the entire artifact as Administrator, and file placement checks for an existing file before writing, leaving a race window. Use trusted artifacts and avoid registry placement on machines you rely on.
- **Dropbox / iCloud:** place a decoy text file in the synced folder from one device; it appears everywhere. Give it its own entry in `worker.json`.
- **Handover page** for others in the household: `npm run handover` writes `household/HANDOVER.md` (no secrets).

## Appendix: DNS decoys (opt-in, expect false alarms)
A DNS canarytoken puts a hostname in a file (a database host in a `.env`) and fires when **anyone looks that name up**. Unlike a Worker path it fires on any lookup, including security tools and scanners that merely read the file, so it can give false alarms that teach you to ignore real ones. The kit does not set these up for you. If you want one anyway: create a DNS token on canarytokens.org, put the hostname it gives you into the file, add it to `tokens.json` (`type: dns`, `embedded_in` the file's other token, or its own `artifact`), and expect `npm run validate` to remind you of this caveat.

## Keep it private
`household/` is git-ignored and holds your topic and token links. Keep it private. Use the wizard’s hidden prompts for access tokens.

`npm run validate` scans local regular files in the repository and selected private directory. It checks known management, decoy and fallback URLs and the ntfy topic, plus recognisable ntfy access tokens, labelled Cloudflare access tokens and exact access token values supplied in the relevant environment variables. Reports identify the file and secret type without showing the value.

- Management URLs belong in the token registry and fallback URLs in the selected Worker config.
- A decoy URL may appear in the registry, the corresponding artifact and its expected placement if that placement falls within the scanned directories.
- The topic can appear in the private directory apart from handover pages.

The scan skips symlinks, Git history, `node_modules` and files outside its roots. Unlabelled Cloudflare tokens can only be recognised if their exact values were supplied in the environment.
