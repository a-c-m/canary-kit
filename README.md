# canary-kit

Plant fake secrets and get alerts if anyone tries to use them.

If you get the alert, it's time to take action.

## The problem

Malware, dodgy editor extensions and coding agents with shell access can look through your files. If you have passwords, cloud keys and `.env` files around, they may read them and send the details to bad guys. You may never know they looked.

## The idea: canary tokens

A canary token is a decoy that alerts you when someone uses it. An unexpected alert gives you something to investigate.

[Thinkst](https://thinkst.com), makers of Thinkst Canary, originated the idea and run the free [canarytokens.org](https://canarytokens.org) service. This independent project has no affiliation with or endorsement from Thinkst. “Canarytokens” and “Thinkst Canary” are Thinkst trademarks and property.

## What this kit adds

- A setup wizard and a Claude Code skill for generating decoy links and placing decoy files.
- Phone alerts via [ntfy](https://ntfy.sh) that name the decoy and where you placed it.
- Optional email backup. The wizard opens the canarytokens.org form so you can create a web token yourself.
- An incident guide and a handover page for your household.

## Bonus if you own a domain

Put the Worker on an unused subdomain of a domain you manage on Cloudflare. A decoy can point to an ordinary-looking URL such as `https://vault.example.com/nas/k7m2qd9x4t1vbn/login`. Common scanner requests such as `/` or `/robots.txt` get a silent 404.

Without a domain, use the Claude Code skill to set up canarytokens.org tokens directly, including fake cloud keys.

## How it works

```mermaid
flowchart TD
    File["Decoy file"] -->|Link to random path| Worker["Your Worker"]
    Worker -->|Matching path| Phone["Phone alert via ntfy"]
    Worker -->|If ntfy fails| Email["Email backup via canarytokens.org"]
    Worker -->|Any other path| Miss["Silent 404"]
```

1. Someone follows the link in a decoy file.
2. The Worker recognises the path, serves a sign-in page and sends an ntfy alert naming the decoy.
3. If ntfy fails and you set up a backup, the Worker requests your canarytokens.org URL to trigger an email.

## Quick start

- Use a computer you own or administer, running macOS or Linux with Bash and `jq` (`brew install jq` or `sudo apt install jq`). Windows placement is experimental. See the [tutorial](docs/TUTORIAL.md#optional-extras) for the Administrator registry-import and file-placement risks.
- Install Node.js 22.18 or later with npm and npx. The kit has no dependencies to install. Deployment downloads Wrangler via npx.
- Have a Cloudflare account, its account ID and an unused subdomain on a domain in that account. The free Cloudflare plan is fine.
- Install the ntfy app on your phone. For authenticated publishing, create an [ntfy access token](docs/TUTORIAL.md#why-an-ntfy-account-token). Have an email address ready for the optional backup token.

Clone or download this repository, open a terminal in the repository folder and run:

```sh
npm run decoys:setup
```

On first run, the wizard asks for your domain and email and writes three sample decoys under the git-ignored `household/` directory. When prompted, press Ctrl-C to choose your own [file locations](docs/TUTORIAL.md#the-wizard-step-by-step), then run the command again.

1. Check the config and subscribe to your private ntfy topic.
2. Review the placement preview and confirm.
3. Create an account-scoped Cloudflare token with an expiry of tomorrow. Cloudflare documents [zone-level Workers Routes Write permission](https://developers.cloudflare.com/workers/authorization/workers/) for attaching a Custom Domain. If Wrangler reports a permissions error, check that permission for your zone as well as Workers Scripts Edit on your account.
4. Paste the Cloudflare and optional ntfy tokens at the hidden prompts to deploy.
5. Open each decoy link once on your phone using mobile data and confirm that each alert arrives.
6. Delete the Cloudflare token.

To preview without deploying or changing your working config, run:

```sh
preview_dir="$(mktemp -d)"
npm run decoys:setup -- --dry-run --dir "$preview_dir"
```

The wizard writes sample config to the temporary directory.

**With Claude Code**, open this folder and ask “Set up canaries on this machine”. The included skill can plan decoys for more devices and guide you through extras such as fake AWS keys. Paste credentials at the wizard prompts.

### Day to day


| Task                                                                    | Command                                   |
| ----------------------------------------------------------------------- | ----------------------------------------- |
| Check your config and placed files                                      | `npm run validate` and `npm run audit`    |
| Redeploy after [changing decoys](docs/TUTORIAL.md#add-or-change-decoys) | `npm run decoys:setup -- --from redeploy` |
| Stream Worker logs                                                      | `npm run decoys:setup -- --logs`          |
| Generate a household handover                                           | `npm run handover`                        |
| Remove decoy files on macOS or Linux                                    | `scripts/place-unix.sh --remove`          |


## Docs

- [Tutorial](docs/TUTORIAL.md) covers setup, Windows placement, synced folders and fake cloud keys.
- [Troubleshooting](docs/TROUBLESHOOTING.md) covers deploy and delivery problems.
- [What to do when it fires](docs/WHAT-TO-DO-WHEN-IT-FIRES.md) covers how to investigate an alert.

## Limits

- The kit detects use of a decoy. Reading a link without opening it, staying offline or skipping the decoys can leave you without an alert.
- Link previews can trigger alerts. Keep decoy URLs private and open them yourself only for self-tests. Fake AWS key alerts can take 2 to 30 minutes.
- Keep `household/` private. It holds the ntfy topic and token links. Cloudflare processes Worker requests, ntfy carries alerts, and Thinkst receives requests to backup tokens when used.
- Version 0.1 was tested end to end on macOS. Raspberry Pi and Windows placement still need testing on real devices.

## Licence

[MIT](LICENSE).

## AI disclosure

AI coding assistants helped write the code and documentation under human direction and review.
