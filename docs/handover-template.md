# Canary setup for {{household}}

Set up on {{date}}. Keep this page; it contains no secrets.

## What is installed
| Device | File | Why it's there |
|---|---|---|
{{#tokens}}| {{host}} | `{{path}}` | {{type}} tripwire |
{{/tokens}}

## How alerts reach you
- Phone: ntfy app, topic saved in your password manager (not written here).
- Email: your backup address at {{email_domain}} (full address not written here).

## Last self-test
{{selftest_date}}

## If an alert fires
See `WHAT-TO-DO-WHEN-IT-FIRES.md`. Short version: check if it was you, if not change key passwords from a different device and review sign-ins.

## Please don't
- Open or click anything in the decoy files.
- Use the fake keys or passwords.
- Share your ntfy topic or token manage links.

## Maintenance
- Once a year, or after any real alert, replace the tokens.
- Add a new device by running the kit on it.

## Remove everything
Run the script with `--remove` (Mac/Pi: `scripts/place-unix.sh --remove`; Windows: `scripts\place-windows.ps1 -Remove`), then disable each token on its manage page.
