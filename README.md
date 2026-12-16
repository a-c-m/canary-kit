# canary-kit

Plant fake secrets on your own computer, so you find out on your phone the moment anything goes looking for real ones.

## The problem
Malware has always searched people's files for secrets they left lying around: old `.env` files, cloud credentials, a "passwords" note from years ago. Now there are AI agents with shell access too. A compromised or over-eager coding agent, a malicious package or a dodgy editor extension can read your home folder just as easily, and you would never know.

## The idea: canary tokens
A canary token is a fake secret that tells you the moment someone uses it. Nobody legitimate has any reason to touch it, so an alert means something is snooping.

The idea, and the free service at [canarytokens.org](https://canarytokens.org), come from [Thinkst](https://thinkst.com) (makers of Thinkst Canary). Do read their work. This project is independent: it is not affiliated with or endorsed by Thinkst, and "Canarytokens" and "Thinkst Canary" are their trademarks and property.

How this kit uses canarytokens.org: it has no official API, so the kit never calls it in the background. The setup wizard opens the canarytokens.org page for you to create one free "Web bug / URL" token with your email address; the kit's Worker uses it as an **email backup**, visiting it only if the phone alert fails. With Claude, you can also add tokens minted through canarytokens.org's web form, such as fake AWS keys, which alert you by email (and by a webhook to your phone) when someone uses them.

## What this kit adds
Setting canaries up by hand is fiddly, and easy to get subtly wrong. Here a **setup wizard**, or an **AI agent** (a Claude Code skill included in this repo), builds the whole thing for you, simply and repeatably:

- creates the decoys, each with its own random, unguessable link;
- places convincing decoy files on your computer (it never overwrites an existing file);
- sends alerts to your phone with the free [ntfy](https://ntfy.sh) app, saying which file was read;
- gives you a what-to-do-when-it-fires guide and writes a handover page for others in your household.

## Bonus if you own a domain
The wizard's default design uses a spare subdomain of a domain you own on Cloudflare (the free plan is fine). Each decoy file holds a link to a random path on a tiny Cloudflare Worker, for example:

```
https://vault.example.com/nas/k7m2qd9x4t1vbn/login
```

- An attacker sees an ordinary-looking link on an ordinary domain, not a canarytokens.org address, so they can't tell it is a canary.
- **Only those exact random paths alert.** Everything else (`/`, `/robots.txt`, any guess) gets a silent 404, so the scanners that crawl every domain cause no false alarms.

No domain? Open this folder in Claude Code and the skill sets up canarytokens.org tokens instead (fake cloud keys need no domain at all), though their links visibly point at canarytokens.

## How it works
```
 decoy file on your computer             your domain (Cloudflare Worker)       your phone
 ~/Documents/Finance/                    vault.example.com/<random path>
   bank-and-tax-logins.txt   ── link ──► plain sign-in page        ──alert──► ntfy app
   "NAS admin: https://vault…"           any other path: silent 404           (email backup via
                                                                               canarytokens.org)
```
1. Something reads a decoy file and follows the link inside it.
2. The Worker recognises the exact random path, shows a bland sign-in page and sends an alert to your ntfy topic, naming the decoy and file, with the time, IP address, country and browser.
3. If ntfy fails, the Worker visits your canarytokens.org backup token and you get an email instead.

## Quick start
You need:
- a **domain on Cloudflare** (free plan is fine) and a free Cloudflare account;
- **Node.js 22.18 or newer** (`node --version`); there are no packages to install;
- a **phone with the free ntfy app**, and a free **ntfy.sh account** for an access token ([why](docs/TUTORIAL.md#why-an-ntfy-account-token));
- an **email address** for the canarytokens backup alert;
- macOS or Linux with `jq` (`brew install jq` / `sudo apt install jq`); for Windows, see the tutorial;
- only computers you own or administer.

```
git clone <this repo> canary-kit && cd canary-kit
npm run decoys:setup
```
That one command is the whole setup. First it asks for your domain and email, then writes a private `household/` folder (git-ignored) with three decoys, random paths and a random ntfy topic. **Choose your own file locations**: the samples are public, so change them before placing (the [tutorial](docs/TUTORIAL.md) shows how). Then it walks you through six steps, opening each page and copying what you must paste:

1. **Check** the config.
2. **Place** the decoy files on this computer (preview first; existing files are never overwritten).
3. **Create** a Cloudflare API token limited to *Workers Scripts: Edit*, expiring tomorrow (the page opens pre-filled).
4. **Paste** that token and your ntfy token at hidden prompts; the Worker is deployed.
5. **Self-test**: open each decoy link once on your phone, on mobile data. Your phone should buzz.
6. **Delete** the Cloudflare token.

Try it safely first: `npm run decoys:setup -- --dry-run` prints every step and changes nothing on Cloudflare.

**With Claude:** open this folder in Claude Code and say "Set up canaries on this machine". The `canary-setup` skill interviews you, plans the decoys with you, adds extras such as fake AWS keys and other devices, and hands the deploy to the wizard (it never asks you to paste a token into chat).

Never open the decoy links yourself except for the self-test.

### Day to day
| I want to | Run |
|---|---|
| Check my setup | `npm run validate` and `npm run audit` |
| Change or add decoys, then redeploy | edit `household/worker.json`, then `npm run decoys:setup -- --from redeploy` |
| See why an alert did not arrive | `npm run decoys:setup -- --logs` |
| Write a handover page for the household | `npm run handover` |
| Remove the decoy files | `scripts/place-unix.sh --remove` |

## Docs
- [docs/TUTORIAL.md](docs/TUTORIAL.md): every step explained, plus optional extras (Windows, Dropbox/iCloud, fake cloud keys).
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md): if something does not work.
- [docs/WHAT-TO-DO-WHEN-IT-FIRES.md](docs/WHAT-TO-DO-WHEN-IT-FIRES.md): what an alert means and what to do next.

## Limits
- **It detects, it does not protect.** It is not antivirus: it tells you someone is snooping, it does not stop them, and by then they have read the file.
- **It only catches what touches a decoy.** Something that goes straight for your real secrets, or never follows the link or uses the keys, stays silent.
- **Offline or careful attackers** won't trigger a link. Someone who recognises canary tokens, or works without internet access, can avoid them.
- **Fake AWS key alerts can lag** by 2 to 30 minutes.
- **Privacy:** alerts go to your phone and email only, but Thinkst (canarytokens.org) sees hits on your backup token, and ntfy carries the alerts. `household/` holds your secrets (ntfy topic, token links): it is git-ignored, so never share or commit it.
- **Status:** v0.1. Tested end to end on macOS. `place-unix.sh` on a Raspberry Pi and `place-windows.ps1` have not been tested on real machines. canarytokens.org's web form may change.

## Licence
MIT: see [LICENSE](LICENSE).
