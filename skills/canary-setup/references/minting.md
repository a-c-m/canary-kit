# Minting tokens on canarytokens.org

canarytokens.org has **no official API**. The only supported route is the web form, so treat this step as the fragile one: keep it in one place, do it once per household, and verify what you see on the page rather than trusting this file.

## Browser mode (preferred)
Use the built-in browser (or Claude in Chrome). For each `planned` token in `tokens.json`:
1. Open https://canarytokens.org/nest/ and pick the token type.
2. Fill: **email** = the person's alert email; **webhook** = the ntfy URL from `alert-sink.md`; **memo** = the token's memo string (`HOST=... | PATH=... | TYPE=... | ID=...`). No personal details in the memo.
3. Create. A phone buzz should arrive from the webhook test.
4. Save what the page gives you:
   - Text-style tokens (AWS key pair; DNS hostname only if the person opts in: it fires on any lookup): build the decoy file contents from the template below and write it to `household/artifacts/<id>.txt`. When one file holds two tokens, write it once under the first token's id; the second entry gets `embedded_in` instead of `artifact`.
   - Downloadable tokens (Word, PDF, Excel, Windows Folder, Sensitive Command): download the file to `household/artifacts/<id>.<ext>`.
   - Copy the token's **manage URL** into `tokens.json` (`manage_url`). Never display it in chat.
5. Set `status: minted` and `artifact`.
Stop and ask the person if: a CAPTCHA appears, the page asks for an account/payment, a token type is missing, or two attempts fail. Do not bypass CAPTCHAs.

## Checklist mode (no browser / non-technical fallback)
Generate `household/CHECKLIST.md`: one row per planned token with the type, email, webhook URL, memo to paste, and a column to paste the result. The person follows it on the website and pastes results back; you then build the artifacts and registry.

## Decoy content templates
- Worker decoys (`bank-and-tax-logins.txt`, `prod-db-dump-2023/.env`, ...) are written by `npm run decoys:setup`; no minting needed.
- AWS `credentials`:
  ```
  [backup-admin]
  aws_access_key_id = <from token>
  aws_secret_access_key = <from token>
  ```
Fake passwords must be obviously not yours (never reuse a real password).

## Gotchas
- AWS key alerts come via CloudTrail and can lag 2-30 minutes.
- Windows Sensitive Command tokens are a `.reg` file needing admin; import for both 64-bit and 32-bit views.
- Do not test tokens by using them. See the self-test step.
