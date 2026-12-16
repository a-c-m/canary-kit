# Alert channel: ntfy + email backup

Worker decoys alert through the Worker (ntfy with the person's account token, canarytokens email as backup). Tokens minted on canarytokens.org (for example AWS keys) have two routes: the person's **email** (required) and one **webhook** to the same ntfy topic. The webhook is sent by canarytokens, anonymously, cannot carry an ntfy token, and may be rate-limited by ntfy.sh; if the topic is locked it is rejected and only the email arrives.

## Setup (non-technical wording)
1. Install the **ntfy** app (iOS/Android). Subscribe to the topic name you generated. Default server `ntfy.sh` is fine; the topic name is the only secret, so make it long and random.
2. Do not share the topic name or screenshots of it.

## Webhook URL to paste into every token
```
https://ntfy.sh/<TOPIC>?tpl=1&t=Canary%20%7B%7B.token_type%7D%7D&m=%7B%7B.memo%7D%7D%20from%20%7B%7B.src_ip%7D%7D%20at%20%7B%7B.time%7D%7D
```
(`%7B%7B` / `%7D%7D` are `{{` / `}}` URL-encoded. The template turns canarytokens' JSON into a readable title and message.)

Canarytokens POSTs JSON with `channel, token_type, src_ip, token, time, memo, manage_url, additional_data`. **Never put `manage_url` in the template**: it is a secret that controls the token.

## Facts to remember
- The webhook is unsigned, has a 2 second timeout and no retries, and is disabled after 5 consecutive failures. That is why email stays on as a backup.
- It must be a public URL; private addresses are rejected.
- canarytokens sends a test POST when you save the webhook (memo "Congrats! The newly saved webhook works"). A phone buzz at creation time means it works.

## Troubleshooting
- No buzz at token creation: check the topic spelling, that the app is subscribed, and that the URL template is encoded correctly. Try a plain `https://ntfy.sh/<TOPIC>` first.
- Buzz arrives but title/message look empty: template syntax wrong; fall back to the plain URL (alerts still arrive as raw JSON) and fix later.
- Self-test email arrives but no push: webhook may have been auto-disabled after errors; re-save it on the token's manage page.
