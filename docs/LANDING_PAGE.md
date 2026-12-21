# Landing page

The public website lives in `site/`: plain HTML and CSS plus one small script (`app.js`), with no build step or runtime dependencies. The icon is copied from `apps/desktop/src-tauri/icons/icon-source.svg`.

The page is laid out as a Workbench window: the project tree is the navigation (a tab strip on narrow screens), content sits in panes divided by hairlines, and the status bar holds the theme and accent switches. The panes are illustrations, not screenshots.

- **Colors** are the app's `--wb-*` tokens and accent presets, copied into `site/style.css`. Change them there when `packages/theme/theme.css` changes.
- **Fonts** (`site/fonts/`, OFL, licenses beside them) are the app's IBM Plex Sans and JetBrains Mono, latin subset, copied from the `@fontsource-variable` packages.
- **The permission request** is one state, `data-request` on `<html>` (`pending`, `running`, `allowed`, `denied`). The hero, the trees, the status bar and the phone each show the elements whose `data-when` lists it, so answering in one place answers everywhere.

## Preview and edit

Serve `site/` with any static HTTP server. For example, from the repo root:

```sh
bunx serve site
```

Edit `site/index.html` for content, `site/style.css` for styling and `site/app.js` for behaviour. Keep asset links relative (`./style.css`) so they work at the custom domain root and under GitHub Pages’ `/workbench/` path. Download buttons point to the latest GitHub release so new releases need no website update.

## Deployment

URL: <https://workbench.starkeydigital.com/>

The repository’s **Settings → Pages → Build and deployment → Source** must be **GitHub Actions**. `.github/workflows/pages.yml` publishes only `site/` when its files or the workflow change on `main`; it can also be run manually from Actions on `main`. No desktop build or credentials are needed. The `github-pages` environment limits deployment to the main branch.

The workflow follows [GitHub’s custom Pages workflow](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

### Custom domain

GitHub Pages settings bind `workbench.starkeydigital.com` to this repository. Cloudflare DNS has a DNS-only (unproxied) CNAME from `workbench.starkeydigital.com` to `starkey-digital.github.io`, with a 300-second TTL. The target must not include `/workbench/`. This explicit record takes precedence over the zone’s wildcard record.

GitHub provisions the TLS certificate; enable **Enforce HTTPS** when the certificate is ready. With an Actions publishing source, GitHub stores the custom domain in repository settings and does not require a `CNAME` file. If changing the domain, update Pages settings, DNS, the repository homepage, this document, the README, and the canonical/Open Graph URLs in `site/index.html`.
