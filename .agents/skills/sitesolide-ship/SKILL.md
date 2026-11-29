---
name: sitesolide-ship
description: Ship sitesolide end to end - commit what is pending on main, push, cut a release, then upgrade production. Use when the author asks to commit, push, release and update, in one go, or to upgrade production to a release already published.
when_to_use: Requests such as "commit, push, release et update", "commit push release et update la prod", "ship it", "sors une release et mets à jour la prod", "release and upgrade everything", "mets la prod à jour", "passe la prod en 0.6.1". Not for a release alone without production (use the repository's `release` skill), nor for a deployment of one project (`sitesolide deploy`).
---

# Shipping sitesolide: commit, push, release, upgrade

The author's routine, in this order, stopping at the first step that fails
and saying what failed, with its output: nothing after a failed step is
attempted. Every step runs from the repository's checkout, on `main`.

To upgrade production to a release already published, without a new one,
start at step 4, once `sitesolide --version` reads that release's tag (if it
does not, install it with the release's install line first).

The rules of the repository's `AGENTS.md` hold throughout, above all its
**Production has no safety net** section: no `caddy stop` or `caddy start`,
nothing tried out on a machine that serves sites, no secret read, no
privileged command run on a machine but through `sitesolide`.

## 1. Commit

`git status`. What is pending is committed on `main`, no branch: the
repository's rules for a commit (`AGENTS.md`, *Writing*), a short title
naming the subject, a body saying why, English only, no em dash, and the
attribution line the session asks for. Never commit a file that may hold a
secret (`*.env`, `*.tfvars`, Terraform's state); when one shows up untracked
in the tree, leave it alone and say so. Nothing pending: say so and go on.

## 2. Push

`git push origin main`. A push refused because `origin` moved: `git pull
--rebase origin main`, the tests again, then push. Never force.

## 3. Release

Read and follow `.agents/skills/release/SKILL.md` of the repository, every
step of its procedure and its notes' format; this skill adds nothing to
them but these choices:

- **`docs/upgrading.md`**: its section is written, committed and pushed before
  the tag, at the top, in the style of the sections below it: *What the
  release brings*, *What `sitesolide upgrade` brings*, *What changes for
  you* when something does, *Going back*.
- **`bin/test.sh`** runs before the tag, in the background: it takes minutes.
- **The rehearsal** (`gh workflow run release.yml --ref main`, then
  `gh run watch <id> --exit-status`) before the tag, the tag's own run after.
- **The workstation's binary** from the release's install line, then
  `sitesolide --version` reads the new tag. Production is upgraded from
  this binary, never from the checkout.

## 4. Upgrade production

The default configuration, `~/.config/sitesolide`. Not in the first quarter
of an hour: the hourly backup starts a few minutes past it. A reload of Caddy
costs every site a tenth of a second; say when it runs.

```bash
sitesolide upgrade --dry-run
sitesolide upgrade
sitesolide upgrade --dry-run   # every component up to date
sitesolide status
ssh "$(jq -r .server ~/.config/sitesolide/config.json)" \
  "sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E '^[0-9]+ checks, ' | tail -n 1"
```

With a second installation, run the same commands again with
`SITESOLIDE_CONFIG_DIR` naming its configuration, and read the zone in the
first output line before going on.

No failed unit, `0 down` at the monitor's next pass (it runs every minute:
wait for one after the upgrade), the sites answering. Anything else: say it,
with what the commands printed, and propose the way back the release's
section of `docs/upgrading.md` gives; never run it without the author.

## 5. Report

In a few lines: the commit(s), the tag and its release link, what production
redeployed, the checks' results, and anything left for the author.
