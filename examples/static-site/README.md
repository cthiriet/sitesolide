# static-site

The smallest project that sitesolide deploys: a directory of files.

```bash
sitesolide deploy
```

It answers at `https://static-site.<your-zone>`. It has no systemd unit, no
Caddy block and no process. Caddy serves `/srv/sites/static-site/public`.

This example is Public. A token must have the permission to deploy public
sites. To restrict the site, add `"portal": true` to the manifest.

If a tool generates your files, add a `build` key. The command runs on your
workstation before the upload. It gets the manifest's `env`, and only the
variables of your environment that locate tools, such as `PATH` and `HOME`.

If the build needs a token, name it under
`"secrets": { "build": ["CMS_TOKEN"] }`. `deploy` reads the value from your
environment, then from `~/.config/sitesolide/secrets/<zone>/<slug>.env`. See
[docs/secrets.md](../../docs/secrets.md#build-secrets).
