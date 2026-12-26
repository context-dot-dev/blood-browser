# Third-party material

The [MIT licence](LICENSE) covers our own code. What comes from others keeps its own licence. Nothing here changes those terms.

**In the program**

| What | Where | Terms |
|---|---|---|
| Unicode character data, CLDR names and formats, ICU4X calendar data, the ICU word lists for Thai, Khmer and Burmese | `pkg/fonts/unidata.blood`, `pkg/unorm`, `pkg/engine/js/intl_data.blood`, `temporal_data.blood`, `date_names.blood`, `pkg/layout/thai_data.blood`, `sea_words_data.blood` | [Unicode License V3](UNICODE-LICENSE.txt); the word lists' own notices are in the same file |
| Built-in fallback font, a renamed subset of Liberation Sans | `pkg/fonts/fallback_data.blood` | [SIL Open Font License 1.1](pkg/fonts/OFL.txt) |
| Public Suffix List | `pkg/netio/suffixes.blood` | [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/); that file stays under it |
| Blood's standard library and packages, and cryptography adapted from its TLS package | the compiled program, `pkg/webcrypto` | MIT, copyright 2026 Anomaly ([text](pkg/webcrypto/LICENSE)); [Blood's own third-party notices](packaging/blood-notices.md) |
| Elementary functions after Sun's fdlibm | `pkg/engine/js/num_math.blood` | Free to use, with the notice kept in the file |
| `pow` after Arm's optimized-routines | `pkg/engine/js/num_pow.blood` | MIT, copyright 2018 Arm Limited |
| Numeric tables of the AV1 specification | `pkg/avif` | [Notice of the Alliance for Open Media](pkg/avif/NOTICE) |
| WebGL names | `pkg/engine/web/webgl_names.blood` | Khronos Group, notice in the file |
| Encoding tables and named characters of the WHATWG standards | `pkg/html/encoding_tables.blood`, `entities_table.blood` | BSD 3-Clause, copyright WHATWG (Apple, Google, Mozilla, Microsoft) |
| Interface definitions of the web standards, from web-platform-tests | `tools/idl/*.idl` and the bindings generated from them | BSD 3-Clause, copyright web-platform-tests contributors; W3C and WHATWG specification terms |

The font code is ours. Its fitting and shaping rules follow the behaviour of FreeType and HarfBuzz.

**On the website and in the tests**

| What | Where | Terms |
|---|---|---|
| Doto, Rethink Sans, IBM Plex Mono | `apps/web/public/fonts` | SIL Open Font License 1.1, texts beside the fonts |
| A renamed subset of Lato | `tests/corpus/assets/web*` | [SIL Open Font License 1.1](tests/corpus/Lato-OFL.txt) |
| The globe in the banner, after Natural Earth | `docs/assets` | Public domain |

web-platform-tests, test262, html5lib-tests, the Playwright and Puppeteer suites, the framework sample apps and all npm packages are fetched when a test or build needs them. They aren't in this repository.

The Context.dev name, logo and pictures of its website (`apps/web/public/brand`, `docs/assets`) belong to Context.dev and aren't covered by the MIT licence. Product names of others belong to their owners.
