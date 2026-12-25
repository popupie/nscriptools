# Third Party Notices

nscriptools uses [iconv-lite](https://github.com/ashtuchkin/iconv-lite)
under the MIT license and [JSZip](https://github.com/Stuk/jszip) under the
MIT license. The export includes the JSZip browser script for save import
and export.

The archive implementation uses the formats documented by
[ONScripter](https://ogapee.github.io/www/onscripter_en.html) and its
[reference implementation](https://github.com/ogapee/onscripter).

[Onscripter-Yuri 0.7.6](https://github.com/YuriSizuku/OnscripterYuri/tree/v0.7.6)
is a separate project under the GNU General Public License version 2.
nscriptools downloads the official runtime release when needed. Every web
export instruments that build's JavaScript and WebAssembly to report drawn
text and coordinates. The WebAssembly instrumentation source is
[src/runtime-text.mjs](src/runtime-text.mjs).

The default Japanese font is [Noto Sans JP](https://github.com/google/fonts/tree/main/ofl/notosansjp)
under the SIL Open Font License version 1.1. The export includes the font
license when it uses the downloaded font.
