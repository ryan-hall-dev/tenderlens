# Fonts

Self-hosted woff2 files (DESIGN.md "Typography"), unmodified from the official releases. All
families are licensed under the SIL Open Font License 1.1 (Overpass is dual licensed OFL-1.1 /
LGPL-2.1; we use it under the OFL); the licence texts are next to the files.

| Family | Files | Source | Licence |
| --- | --- | --- | --- |
| Overpass 400/600/800/900 | `Overpass-Regular.woff2`, `Overpass-SemiBold.woff2`, `Overpass-ExtraBold.woff2`, `Overpass-Black.woff2` | [RedHatOfficial/Overpass v3.0.5](https://github.com/RedHatOfficial/Overpass/releases/tag/v3.0.5) (`overpass-3.0.5.zip`, `webfonts/overpass-webfont/overpass-{regular,semibold,extrabold,heavy}.woff2`, renamed) | `OFL-Overpass.txt` |
| Overpass Mono 400/600 | `OverpassMono-Regular.woff2`, `OverpassMono-SemiBold.woff2` | [RedHatOfficial/Overpass v3.0.5](https://github.com/RedHatOfficial/Overpass/releases/tag/v3.0.5) (`overpass-3.0.5.zip`, `webfonts/overpass-mono-webfont/overpass-mono-{regular,semibold}.woff2`, renamed; the release has no 500 weight) | `OFL-Overpass.txt` |
| Source Serif 4 400/600 | `SourceSerif4-Regular.woff2`, `SourceSerif4-Semibold.woff2` | [adobe-fonts/source-serif 4.005R](https://github.com/adobe-fonts/source-serif/releases/tag/4.005R) (`source-serif-4.005_WOFF2.zip`, `TTF/*.ttf.woff2`, renamed) | `OFL-SourceSerif4.txt` |

`css/tokens.css` declares the `@font-face` rules for Overpass, Overpass Mono and Source Serif 4.
The demo-video tools (`scripts/demo-video/video-assembler.mjs`, `docs/submission/video-opening/`,
`docs/submission/video-chapters/`) load the same files directly.
