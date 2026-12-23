# bun-app

A project with a service: a port, a start command and static files.

```bash
sitesolide deploy
```

`routes` sends only `/api/*` to Bun. Caddy serves `index.html` and the other
files of `public/`.

The service runs under its own account and sees only this project's folders.
With `"network": "localhost"`, it cannot reach another machine, and DNS does
not work. To call an API, list its hosts under `egress`, or set
`"network": "outbound"`.

To give the service a secret, declare its name, never its value:

```json
"secrets": ["API_KEY", "SESSION_SECRET"]
```

Then set the values on the machine, from this folder or in the dashboard's
*Secrets* section, and deploy:

```bash
sitesolide secrets set API_KEY              # typed at a prompt that does not show it
sitesolide secrets generate SESSION_SECRET  # generated on the machine, never shown
```

If a value is missing, `deploy` asks for it at a terminal. It does not stop.
The service reads `process.env.API_KEY`. Put a value that anyone may read, such
as a public URL, in `env`. See [docs/secrets.md](../../docs/secrets.md).
