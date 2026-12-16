# Troubleshooting

First look: `npm run validate`, then `npm run decoys:setup -- --logs`, open the decoy URL on your phone, and read the line that says `alert <id> delivered` or `NOT DELIVERED`. Stored invocation logs are disabled by default. Use the live stream for delivery messages.

## I opened a decoy URL and nothing buzzed
| The log shows | Meaning and fix |
|---|---|
| `ntfy=HTTP 429` | ntfy.sh rate-limited the anonymous Worker (Cloudflare shares IP addresses). Create a free ntfy account token and run `npm run decoys:setup -- --from redeploy`. If it persists with a token, your account has no tier: rely on the canarytokens backup, a paid plan or self-hosted ntfy. |
| `ntfy=HTTP 401/403` | The token was rejected or has no access to the topic. Make a new token and redeploy. |
| `the NTFY_URL secret is not set` | The deploy did not finish. Run `--from redeploy`. |
| `ntfy=ok` but no buzz | The phone is not subscribed to the same topic, or its notifications are off. Check the topic in `household/household.yaml` against the app. |
| `delivered via fallback` | Only the canarytokens backup worked (check your email). Fix ntfy as above. |
| no line at all | Either the request never reached the Worker (see the next section), or the URL is not an exact decoy path: compare it with `household/worker.json` (paths are case-sensitive). |

## The page does not load ("server not found" or a certificate error)
- **Test on mobile data.** A home router or resolver can cache "does not exist" (NXDOMAIN) from before the new DNS record existed, for minutes to hours. Switch your phone's wifi off, or run `dig +short connect.example.com @1.1.1.1`.
- Certificates take a minute or two after the first deploy. Deployment retries the hostname check. Run `--from selftest` later to retry the manual alert test.
- Check the host under Workers & Pages > your Worker > Settings > Domains.

## Deploy problems
- **Token rejected ("not valid", `code 1000`):** the paste was wrong, expired or already deleted. The wizard cleans pasted text and tells you which. Create a fresh token (`--from redeploy`).
- **Cloudflare permission error:** check **Account > Workers Scripts > Edit** for the configured account, and **Zone > Workers Routes > Edit** and **Zone > DNS > Read** for the decoy zone.
- **Worker, Custom Domain or DNS collision:** verify the named resource in Cloudflare. For a new setup, pick an unused name or hostname. For an existing kit deployment, keep the current names and paths for the first upgrade. Confirm replacement only after you have established ownership and intend to change the resource.
- **`npx` or wrangler cannot download:** Node must be 22.18 or newer and the machine online.
- **"host is not inside zone":** `host` must end with your `zone`.

## Config problems
- `path needs a random segment`: use `node scripts/names.ts` to get one. Guessable paths would fire on scanners.
- `id ... is not in tokens.json` or `differs from token`: `worker.json` and `tokens.json` must agree on id, device and file (and the token's `alias` is the full URL).
- **A secret appears outside its expected location:** remove the copy from the file named by validation. See the [scan coverage](TUTORIAL.md#keep-it-private). A successful redeploy removes the obsolete generated Wrangler config from older versions.
- A **warning** about `old_redirect_rule` or a DNS `alias` is harmless: delete that line (`worker.json`) or the `alias` (`tokens.json`) of non-web tokens.

## False alarms
- Only exact paths alert, so a hit means someone requested that URL. Link-preview bots (chat apps, email scanners) do fetch URLs they see: do not paste decoy URLs into messages.
- Your own backup or search tool may read the decoy file but will not request the link.
- Any alert you cannot explain: see WHAT-TO-DO-WHEN-IT-FIRES.md.

## Tokens and cleanup
- **Delete the Cloudflare token** after every deploy (My Profile > API Tokens). `--from redeploy` makes a new one each time.
- **Remove everything:** `scripts/place-unix.sh --remove`, then delete the Worker (Workers & Pages > your Worker > Settings > Delete) and disable the canarytokens backup on its manage page.
- **Upgrading an older config:** delete `old_redirect_rule` from `worker.json` and any DNS `alias` from `tokens.json`; the Redirect Rule or DNS records you made by hand for decoys can be deleted in the dashboard. Then `npm run validate`.
