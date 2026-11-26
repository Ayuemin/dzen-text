# Third-party notices

## Russian synonym dictionary

The application bundles a compact derivative of the open-source repository `egorkaru/synonym_dictionary`.

- Repository author/copyright holder: Egor Rudinsky
- License: MIT
- Dictionary content: based on N. Abramov's Russian synonym dictionary

The original repository's MIT license is preserved in `licenses/synonym_dictionary-MIT.txt`.
The bundled runtime file is `app/src/main/assets/synonyms_compact.json`.

## Hunspell (spell checker engine)

- Version: 1.7.2, upstream commit `2969be996acad84b91ab3875b1816636fe61a40e`.
- License: MPL 1.1 (tri-license; this project uses the MPL 1.1 option).
- The complete license text is shipped inside the APK as `assets/licenses/hunspell-MPL-1.1.txt`
  and prepared by `tools/prepare_hunspell_assets.sh`.

## LibreOffice Russian dictionary (ru_RU)

- Source: `LibreOffice/dictionaries`, pinned commit `32b006a2c22a4ac7e8ed3f03346f7b3d85a970a4`.
- Files: `ru_RU.aff`, `ru_RU.dic` (SHA-256 checked during preparation).
- Copyright and license notice from the dictionary README is shipped as
  `assets/licenses/LibreOffice-ru_RU-README.txt` and `assets/hunspell/README_ru_RU.txt`.
- Provenance record with commit ids and checksums: `assets/hunspell/PROVENANCE.txt`.
