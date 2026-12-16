---
name: canary-setup
description: Guided, repeatable setup of canary tokens (tripwire files like fake login notes, fake AWS keys, decoy docs) on the user's own devices with one alert channel. Use when someone asks to set up canaries/tripwires/honeytokens, run canary setup on this machine, or add a device.
---

# canary-setup

Set up tripwire files on devices the person **owns or administers**, with alerts going to **their own** phone. The person may be non-technical: use plain words, one question at a time, never ask them to edit files.

State lives in `household/` (gitignored, private):
- `household.yaml` - who, devices, alert channel (written by you from the interview)
- `tokens.json` - the registry (one entry per token; see `schema/tokens.schema.json`)
- `artifacts/` - the decoy file contents / downloaded token files

## Hard rules
- Only instrument devices the person says they own or administer. Never deploy on someone else's or an employer's device without their say-so.
- Never create, place, or remove anything before the person approves the plan.
- Never trigger a token yourself (opening a decoy, using fake keys, visiting a token URL). The only test is the human-confirmed self-test.
- Never put real secrets, real names, or personal details in memos or decoy contents. Memos look like `HOST=mbp | PATH=~/Documents/Finance/bank-and-tax-logins.txt | TYPE=web | ID=mac1-003`.
- Treat `manage_url` values as secrets: store only in `tokens.json`, never print them into chat, ntfy, or docs.
- The alert channel, email and registry belong to the person. Never reuse another household's.

## Flow

### 0. Detect context
Is `household/household.yaml` present? If yes, skip to the right step: new device -> step 3; Worker decoys not deployed -> step 2; otherwise ask what they want (add decoys, add device, audit, remove).
Detect this machine's OS and hostname exactly as the scripts do: Mac/Pi `uname -s` and `hostname -s` (not plain `hostname`, which adds `.local`), Windows `$env:COMPUTERNAME`. Confirm: "I think this is a Mac called X. Right?" Record it as the device's `name` in `household.yaml` and as `host` in `tokens.json`; matching is case-insensitive.
Registry `os` values: `mac` (`place-unix.sh` on macOS), `pi` / `linux` (`place-unix.sh` on Linux), `windows` (`place-windows.ps1`).

### 1. Intake (plain English; one or two questions at a time)
Ask: household name; devices (nickname, OS, which one this is); whether they own a **domain on Cloudflare** (the default design needs it); alert email (the canarytokens backup). Phone alerts use the free **ntfy** app. The wizard generates the secret topic; explain that anyone who knows it can read alerts. Write `household/household.yaml` (shape: `examples/household.example.yaml`) or let the wizard write it.

### 2. Decoys on their domain (the default)
Tell the person to run **`npm run decoys:setup`** themselves in their own terminal. It writes the private config (random decoy paths, random ntfy topic), places the files, deploys the Worker with a scoped short-lived Cloudflare token and their ntfy token, runs the self-test and reminds them to delete the token. See `docs/TUTORIAL.md`. Never ask them to paste a token into chat or a file, never log in or deploy for them, never print paths, topic or fallback URLs, and never put real domains or paths in committed files. Only exact random paths alert; everything else is a silent 404.
Before placing, help the person choose their own decoy file locations (plausible for their machine, not the samples in this kit or its docs): set each `file` in `household/worker.json` and the matching `path`/memo in `household/tokens.json`, then `npm run validate`.
No domain on Cloudflare: use canarytokens web tokens as in step 3; their URLs are random but visibly canarytokens.

### 3. Optional extras: fake cloud keys and other token types
Plan (the human gate): show a plain table (device, file, what fires it, caution). Offer "Basic" (text/credential decoys) or "More" (adds Word/PDF decoys, Windows folder and command tokens). Get a clear yes before creating or placing anything. Save the approved list as `status: planned` entries in `tokens.json`.
Mint with `references/minting.md` (canarytokens.org, the person's email, and the ntfy webhook from `references/alert-sink.md`); save artifacts under `household/artifacts/`, record `artifact`, `manage_url`, set `status: minted`. If the browser path fails twice, give the person a checklist (`household/CHECKLIST.md`: token type, email, webhook, memo to paste, a column for the result).
DNS decoys are opt-in only and carry a caveat you must say out loud: a DNS token fires on ANY lookup of its name, including scanners and tools that merely read the file, so it can give false alarms.

### 4. Place on this device
First `node scripts/validate.ts` (Node 22.18+); fix every ERROR. Then `scripts/place-unix.sh` (Mac/Pi) or `scripts/place-windows.ps1`: always `--dry-run` / `-DryRun` first, show the output, then run for real. Scripts are idempotent: an identical decoy reports `OK`, any other existing file reports `EXISTS` and is left alone. If no tokens match this host, check the device name or pass `--host` / `-HostName`. Mark entries `placed` with a date; `node scripts/audit.ts` should read `OK` for all. Windows extras the script cannot do silently: a Defender exclusion for a folder token and turning off the Explorer preview pane for decoy folders.

### 5. Other devices
On each other device: install this kit and say "set up canaries on this machine". Cloud decoys are placed once and sync. Pi LAN sensor (optional): `references/placements.md`.

### 6. Self-test (human confirmed)
Never trigger a token yourself. The person opens ONE decoy URL on purpose, on their phone over mobile data, and confirms the buzz. No alert: `docs/TROUBLESHOOTING.md`. Record `selftest: passed:<date>`.

### 7. Handover
`node scripts/handover.ts` fills `docs/handover-template.md` into `household/HANDOVER.md` (placed tokens only; refuses to write a `manage_url`, the topic or the full email). Tell them what is installed, what an alert means (`docs/WHAT-TO-DO-WHEN-IT-FIRES.md`) and how to remove everything.

## Alert response (give this when asked)
A real alert means someone or something opened a decoy. Check whether it was you, a family member, a repair tech, or a backup/AV scan (look at the memo, time and IP). If not, assume the device or account is compromised: change key passwords from a different device, enable 2FA, review Dropbox/iCloud sign-in lists.

## Audit / rotate / remove
- Audit: `node scripts/audit.ts` (read-only, this machine only). Reports `OK`, `MISSING`, `CHANGED`, `STALE` (on disk but registry says minted), `LEFTOVER` (retired but still on disk), `ROTATE` / `ROTATE-SOON` (`rotate_by` passed or within 30 days). Exits 1 when something needs attention. It only hashes file bytes, so it never fires a token.
- Rotate yearly or after any real trigger: mint new, place new, mark old `retired`, disable the old token on its manage page.
- Remove: run the script with `--remove` (Windows `-Remove`; Administrator for `.reg` tokens), then mark entries `retired`. It deletes only files byte-identical to the decoy, then any folder it leaves empty (never top-level folders like Documents, never synced folders). Keep retired entries' artifacts so old decoys can still be removed.
