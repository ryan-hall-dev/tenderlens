# Vendored browser libraries

Copied byte-for-byte from the published npm package. Never edit these files; re-vendor instead.
They are excluded from `eslint` (eslint.config.js) and from the typecheck (jsconfig.json).

## fflate 0.8.4 (MIT)

| File | Source in the package |
|---|---|
| `fflate.js` | `esm/browser.js` |
| `fflate.d.ts` | `esm/browser.d.ts` (types for `fflate.js`, used by the typecheck) |
| `fflate-LICENSE` | `LICENSE` |

- Source: https://registry.npmjs.org/fflate/-/fflate-0.8.4.tgz (https://github.com/101arrowz/fflate)
- Tarball shasum (sha1, matches `npm view fflate@0.8.4 dist.shasum`): `a30a20ba2cadec377d4a029cb9e530e9af10c880`
- Tarball integrity (matches `npm view fflate@0.8.4 dist.integrity`): `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`
- sha256 of `fflate.js`: `5b481cfde32ce03ade6f88e8be3561ffacb56962ae4451da4506b0ed3a6c378c`
- sha256 of `fflate.d.ts`: `8db1fbeb8d45fb988526020d4e9898e1809a3900ff1a3d6aabe4fdc03c51f84d`

Used by `js/xlsx.js` (the streaming raw-deflate decompressor class, to read .xlsx uploads) and by
`scripts/make-pricing-template-xlsx.mjs` (`zipSync`, to write the Excel template). Only the
synchronous APIs are used: fflate's asynchronous APIs start Web Workers from blob URLs, which
the TenderLens Content-Security-Policy does not allow.

To re-vendor: `npm pack fflate@<version>` in a scratch folder, compare the tarball's sha1 and
sha512 with `npm view fflate@<version> dist`, copy the three files above, check that
`fflate.js` contains no build-token marker (two percent signs) and no `eval` or `new Function`,
then update this file.
