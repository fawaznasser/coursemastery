# Rich text (Markdown + LaTeX + images)

`rich-text.js` here is bundled into `../vendor/rich-text.js`, which the
student and admin pages load on demand. The site's Content-Security-Policy
only allows scripts from the site itself, so the libraries are bundled and
served locally instead of from a CDN.

Bundled versions: marked 15, DOMPurify 3, KaTeX 0.16 (fonts and CSS copied
into `../vendor/katex/`).

To rebuild after editing `rich-text.js`:

```bash
mkdir -p /tmp/richbuild && cd /tmp/richbuild
npm init -y && npm i marked@15 dompurify@3 katex@0.16 esbuild@0.24
npx esbuild <repo>/frontend/rich-text-src/rich-text.js --bundle --format=esm --minify --main-fields=module,main \
  --legal-comments=eof --outfile=<repo>/frontend/vendor/rich-text.js
cp node_modules/katex/dist/katex.min.css <repo>/frontend/vendor/katex/
cp node_modules/katex/dist/fonts/*.woff2 <repo>/frontend/vendor/katex/fonts/
```

Then bump `?v=RICH5` where the pages import it.

## Writing content

- Markdown: `# heading`, `**bold**`, lists, tables, `> tips`.
- Math: `$inline$`, `$$display$$`, `\(inline\)`, `\[display\]`. A plain price such
  as `$50` stays text; write `\$` to force a literal dollar sign.
- Images and GIFs: `![description](https://...)`. In the admin page, "Upload
  Image/GIF/Video" uploads the file and inserts this for you. Links ending in
  .mp4 or .webm show as a video player with sound.
