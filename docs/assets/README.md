# Brand assets

| File | Use |
|---|---|
| `logo.svg` | The logo in the README. Its colour, `#14899a`, is legible on a light and on a dark background. |
| `logo-light.svg`, `logo-dark.svg`, `mark.svg` | Sources of the brand. No page of this repository uses them. |
| `social-preview.png` | The social card of the repository, 1280 × 640. GitHub does not read this file. Upload a new card by hand in *Settings*, *Social preview*. |
| `screenshots/dashboard.png` | The screenshot in the README, 2624 × 1804. |

## The logo

The mark is a square with two slits that form an S. The slits are transparent.
The wordmark is Hanken Grotesk, weight 600, converted to outlines. Thus the
file does not need the font.

| Colour | Value |
|---|---|
| Mark | a gradient from `#14899a` to `#0a5560` |
| Wordmark in `logo.svg` | `#14899a` |
| Accent of the dashboard, light theme | `#0b6e79` |

The dashboard and the portal draw the same mark. If you change it, change these
files too:

- `dashboard/web/src/components/logo.tsx`
- `dashboard/web/src/styles/global.css`, the `mark-hi` and `mark-lo` tokens
- `dashboard/web/src/document.ts`, the favicon
- `portal/src/page.ts` and `portal/public/index.html`.

Do not use red for the brand. The dashboard and the portal use red for errors.

## The screenshot

The screenshot shows the real dashboard with fictitious sites. To start the
dashboard with these sites, run:

```bash
cd dashboard
SITESOLIDE_BUILD_VERSION=v0.22.0 bun run build   # the version that the sidebar shows
BENCH_SHOWCASE=1 bun run page-bench              # http://localhost:4322, password: demo
```

1. Set the browser window to 1440 × 900, at a scale factor of 2, in the light
   theme.
2. In the options of the setup guide, select *Hide the setup guide*.
3. Capture the *Sites* page.
4. Replace the page in the current image. The page is 2400 × 1500, at 112
   pixels from the left and 188 pixels from the top.
5. Make sure that the image shows no real domain, person or address.

The tools that draw the window frame and the social card are not in this
repository.
