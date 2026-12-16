# Placements (what to plant where)

Rules: bait should look valuable, sit where a snooper looks first, and be somewhere **you never open by accident**. Prefer text/credential tokens and Worker links: they fire only on *use*, so your own previews and sync clients don't set them off.

## Basic set (recommended default)
The paths below are samples. They are public, so pick your own plausible locations rather than copying them.

| OS | File | Token type | Notes |
|---|---|---|---|
| Mac / Pi / Linux | `~/Documents/Finance/bank-and-tax-logins.txt`, `~/Downloads/prod-db-dump-2023/.env`, `~/Documents/crypto/wallet-seed-backup.txt` | Worker decoy (`web`): a link with a random path on your own domain | Written by `npm run decoys:setup`. Never open the link yourself |
| Mac / Pi | `~/Documents/ssh-and-vpn-keys-export/credentials` (profile `[backup-admin]`) | AWS keys | Fires when someone *uses* the keys. Alerts can lag 2-30 min |
| Windows | the same paths under `%USERPROFILE%\` | Worker decoy / AWS keys | Not in `~\.aws`: the scripts never edit an existing file |
| Dropbox / iCloud root | `Shared/crypto-wallet-seeds.txt` | Worker decoy | Syncs to every device: place once |

Cloud decoys: one registry entry, `host` = the device that places it, `cloud` = `dropbox` / `icloud`. Default paths: `~/Dropbox/` (Mac) and `~/Library/Mobile Documents/com~apple~CloudDocs/` (iCloud Drive on a Mac). Other devices see the synced copy and do nothing.

A file that holds two tokens makes two registry entries: the second sets `embedded_in` to the first's id and has no artifact. The scripts place the file once.

## More set (adds risk of self-triggering)
| OS | File | Token type | Caution |
|---|---|---|---|
| Windows | Folder named `Bank Statements` or `Tax Returns` | Windows Folder (`desktop.ini`) | Fires if *you* browse it; add a Defender exclusion |
| Windows | `whoami.exe`, `klist.exe` | Sensitive Command (`.reg`, admin) | Pick commands you never run; import for 64 and 32-bit |
| Mac / Windows | `Passwords-2026.docx`, `Wallet-Recovery.pdf` in a rarely opened folder | Word / PDF | Quick Look / preview pane can fire these. Not in synced roots |
| Mac / Pi | `~/.ssh` decoy key | Use Tracebit CLI, not hand-made | Don't hand-craft SSH keys |

## Pi LAN sensor (optional)
OpenCanary on the Pi (`pip install opencanary`, `opencanaryd --copyconfig`): enable a few believable services (SSH on a non-standard port, HTTP login, SMB/FTP), set `device.node_id` to the Pi's name, add a `WebhookHandler` pointing at the same ntfy URL, run it under systemd as a non-root user. Test with a port scan from another device on the LAN.

## What is realistically detectable
- Stolen/borrowed device: good, if the intruder opens or uses the bait while online.
- Cloud account (Dropbox/iCloud): partial. Providers rarely fire tokens by themselves, and iCloud has no access log. You catch someone who downloads and opens the decoy, or uses a credential found in it.
- Smart attackers avoid obvious bait, work offline, or recognise canarytokens domains. Tokens catch the curious and the automated, not everyone.

## Avoiding self-triggers
Keep Word/PDF decoys out of folders you browse and out of synced roots; use credential/text decoys there. Don't run backups or "test credentials" jobs against bait folders. AV scans can trip Windows folder tokens: add an exclusion.

Worker decoys only fire for someone who read the file and requested the exact link. DNS decoys (a hostname in a file) are opt-in: they fire on any lookup. See `docs/TUTORIAL.md`.
