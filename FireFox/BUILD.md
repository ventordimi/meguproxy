# Сборка для проверки на AMO / Build instructions for AMO review

Весь код расширения написан вручную и не обрабатывается никакими инструментами,
кроме одного файла: `vendor/codemirror.js`.

All extension code is hand-written and shipped as-is, except `vendor/codemirror.js`.

`vendor/codemirror.js` is CodeMirror 6 (MIT, https://codemirror.net), bundled and
minified with esbuild from the npm packages pinned in `vendor/build/package-lock.json`.

Environment: Linux, Node.js 22.x, npm 10.x

```
cd vendor/build
npm ci
npm run build        # writes ../codemirror.js
```

The result is byte-identical to the shipped `vendor/codemirror.js`.

Package the extension (excluding build sources):

```
npx web-ext build -s . --ignore-files "vendor/build/**" README.md BUILD.md
```
