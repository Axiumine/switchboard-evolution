# Colour themes: sources and licences

The themes of `app-theme-data.js`. The UI and syntax colours come from a collection of
Visual Studio Code's built-in themes and popular Marketplace themes; the 16 ANSI terminal
colours come from the published source of each theme, below. Where the published version
had moved away from the collected colours, the release that matches them was used (Ayu,
Tokyo Night Light).

## Licences to check

- **Colorsublime-derived built-ins** (Abyss, Kimbie Dark, Monokai, Monokai Dimmed, Quiet
  Light, Red, Solarized Dark and Light, Tomorrow Night Blue): Visual Studio Code ships them
  under the MIT notice of Colorsublime-Themes, a collection of themes by many authors; the
  manifest of VS Code's Abyss folder still carries a note to check those licences.

Every other theme is under the MIT License of its own project.

Palenight (Material Theme) is not included: its redistribution is not clearly allowed.

## Themes

| Theme | Source | Ref | Licence | ANSI colours |
|---|---|---|---|---|
| Dark Modern | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/dark_modern.json) | `85534ede83ff` | MIT | [VS Code's default dark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Light Modern | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/light_modern.json) | `85534ede83ff` | MIT | [VS Code's default light terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Dark+ | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/dark_plus.json) | `85534ede83ff` | MIT | [VS Code's default dark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Light+ | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/light_plus.json) | `85534ede83ff` | MIT | [VS Code's default light terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Dark (Visual Studio) | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/dark_vs.json) | `85534ede83ff` | MIT | [VS Code's default dark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Light (Visual Studio) | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/light_vs.json) | `85534ede83ff` | MIT | [VS Code's default light terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| High Contrast | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/hc_black.json) | `85534ede83ff` | MIT | [VS Code's default hcDark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| High Contrast Light | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-defaults/themes/hc_light.json) | `85534ede83ff` | MIT | [VS Code's default hcLight terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Abyss | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-abyss/themes/abyss-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| Kimbie Dark | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-kimbie-dark/themes/kimbie-dark-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | [VS Code's default dark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Monokai | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-monokai/themes/monokai-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| Monokai Dimmed | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-monokai-dimmed/themes/dimmed-monokai-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| Quiet Light | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-quietlight/themes/quietlight-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | [VS Code's default light terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Red | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-red/themes/Red-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | [VS Code's default dark terminal palette](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/src/vs/workbench/contrib/terminal/common/terminalColorRegistry.ts) |
| Solarized Dark | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-solarized-dark/themes/solarized-dark-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| Solarized Light | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-solarized-light/themes/solarized-light-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| Tomorrow Night Blue | [microsoft/vscode](https://github.com/microsoft/vscode/blob/85534ede83ff56f5d19bd527d4427ad5fceddff8/extensions/theme-tomorrow-night-blue/themes/tomorrow-night-blue-color-theme.json) | `85534ede83ff` | MIT (colours from Colorsublime-Themes, MIT) | the theme file |
| One Dark Pro | [Binaryify/OneDark-Pro](https://github.com/Binaryify/OneDark-Pro/blob/c2f18e25bd971c25dbbdb15df153d5fefd62b5cf/themes/OneDark-Pro.json) | `c2f18e25bd97` | MIT | the theme file |
| Dracula | [dracula/visual-studio-code](https://github.com/dracula/visual-studio-code/blob/b50e62e320906d5f57a8bf05fd6ddf23b890d6dd/src/dracula.yml) | `b50e62e32090` | MIT | the same file |
| GitHub Dark Default | [GitHub.github-vscode-theme](https://open-vsx.org/extension/GitHub/github-vscode-theme/6.3.5) `themes/dark-default.json`, built from [primer/github-vscode-theme](https://github.com/primer/github-vscode-theme) | `6.3.5` | MIT | the same file |
| GitHub Dark Dimmed | [GitHub.github-vscode-theme](https://open-vsx.org/extension/GitHub/github-vscode-theme/6.3.5) `themes/dark-dimmed.json`, built from [primer/github-vscode-theme](https://github.com/primer/github-vscode-theme) | `6.3.5` | MIT | the same file |
| GitHub Light Default | [GitHub.github-vscode-theme](https://open-vsx.org/extension/GitHub/github-vscode-theme/6.3.5) `themes/light-default.json`, built from [primer/github-vscode-theme](https://github.com/primer/github-vscode-theme) | `6.3.5` | MIT | the same file |
| Catppuccin Mocha | [catppuccin/vscode](https://github.com/catppuccin/vscode/tree/befc9e6fc41980f4241408f7049755d47c06ff45) with [catppuccin/palette](https://github.com/catppuccin/palette/blob/07d02aa110ef9eb7e7427afca5c73ba9cf7f8ebd/palette.json) | `befc9e6fc419 / 07d02aa110ef` | MIT | palette.json, ansiColors |
| Catppuccin Macchiato | [catppuccin/vscode](https://github.com/catppuccin/vscode/tree/befc9e6fc41980f4241408f7049755d47c06ff45) with [catppuccin/palette](https://github.com/catppuccin/palette/blob/07d02aa110ef9eb7e7427afca5c73ba9cf7f8ebd/palette.json) | `befc9e6fc419 / 07d02aa110ef` | MIT | palette.json, ansiColors |
| Catppuccin Frappé | [catppuccin/vscode](https://github.com/catppuccin/vscode/tree/befc9e6fc41980f4241408f7049755d47c06ff45) with [catppuccin/palette](https://github.com/catppuccin/palette/blob/07d02aa110ef9eb7e7427afca5c73ba9cf7f8ebd/palette.json) | `befc9e6fc419 / 07d02aa110ef` | MIT | palette.json, ansiColors |
| Catppuccin Latte | [catppuccin/vscode](https://github.com/catppuccin/vscode/tree/befc9e6fc41980f4241408f7049755d47c06ff45) with [catppuccin/palette](https://github.com/catppuccin/palette/blob/07d02aa110ef9eb7e7427afca5c73ba9cf7f8ebd/palette.json) | `befc9e6fc419 / 07d02aa110ef` | MIT | palette.json, ansiColors |
| Tokyo Night | [tokyo-night/tokyo-night-vscode-theme](https://github.com/tokyo-night/tokyo-night-vscode-theme/blob/7c0f11eaef322f293621ca7befe462214b7ea468/themes/tokyo-night-color-theme.json) | `7c0f11eaef32` | MIT | the theme file |
| Tokyo Night Storm | [tokyo-night/tokyo-night-vscode-theme](https://github.com/tokyo-night/tokyo-night-vscode-theme/blob/7c0f11eaef322f293621ca7befe462214b7ea468/themes/tokyo-night-storm-color-theme.json) | `7c0f11eaef32` | MIT | the theme file |
| Tokyo Night Light | [tokyo-night/tokyo-night-vscode-theme](https://github.com/tokyo-night/tokyo-night-vscode-theme/blob/7849fd3c21687e5861f83e3de6091164332de019/themes/tokyo-night-light-color-theme.json) | `7849fd3c2168` | MIT | the theme file |
| Nord | [nordtheme/visual-studio-code](https://github.com/nordtheme/visual-studio-code/blob/8ead09822c02d0d49d0f764104505e5a34d3689f/themes/nord-color-theme.json) | `8ead09822c02` | MIT | the theme file |
| Gruvbox Dark Medium | [jdinhify/vscode-theme-gruvbox](https://github.com/jdinhify/vscode-theme-gruvbox/blob/5538f16b660b5ebf12450e5dfcf15e6f9f64960a/src/colors/base.ts) | `5538f16b660b` | MIT | src/colors/base.ts over src/shared.ts |
| Gruvbox Light Medium | [jdinhify/vscode-theme-gruvbox](https://github.com/jdinhify/vscode-theme-gruvbox/blob/5538f16b660b5ebf12450e5dfcf15e6f9f64960a/src/colors/base.ts) | `5538f16b660b` | MIT | src/colors/base.ts over src/shared.ts |
| Night Owl | [sdras/night-owl-vscode-theme](https://github.com/sdras/night-owl-vscode-theme/blob/cc291eba7976b20d7c66bde6883c27b902196b07/themes/Night%20Owl-color-theme.json) | `cc291eba7976` | MIT | the theme file |
| Light Owl | [sdras/night-owl-vscode-theme](https://github.com/sdras/night-owl-vscode-theme/blob/cc291eba7976b20d7c66bde6883c27b902196b07/themes/Night%20Owl-Light-color-theme.json) | `cc291eba7976` | MIT | the theme file |
| Ayu Dark | [teabyii.ayu](https://open-vsx.org/extension/teabyii/ayu/1.0.3) `ayu-dark.json`, built from [ayu-theme/vscode-ayu](https://github.com/ayu-theme/vscode-ayu) | `1.0.3` | MIT | the same file |
| Ayu Mirage | [teabyii.ayu](https://open-vsx.org/extension/teabyii/ayu/0.20.2) `ayu-mirage.json`, built from [ayu-theme/vscode-ayu](https://github.com/ayu-theme/vscode-ayu) | `0.20.2` | MIT | the same file |
| Ayu Light | [teabyii.ayu](https://open-vsx.org/extension/teabyii/ayu/1.0.3) `ayu-light.json`, built from [ayu-theme/vscode-ayu](https://github.com/ayu-theme/vscode-ayu) | `1.0.3` | MIT | the same file |
| Rosé Pine | [rose-pine/vscode](https://github.com/rose-pine/vscode/blob/d8f5ebe8e096fa833e997c07eb7685ee1677a4ba/themes/rose-pine-color-theme.json) | `d8f5ebe8e096` | MIT | the theme file |
| Rosé Pine Dawn | [rose-pine/vscode](https://github.com/rose-pine/vscode/blob/d8f5ebe8e096fa833e997c07eb7685ee1677a4ba/themes/rose-pine-dawn-color-theme.json) | `d8f5ebe8e096` | MIT | the theme file |
| SynthWave '84 | [robb0wen/synthwave-vscode](https://github.com/robb0wen/synthwave-vscode/blob/ecfa2fe1279f7233663fa3f98a96e6756000567b/themes/synthwave-color-theme.json) | `ecfa2fe1279f` | MIT | the theme file; Black, White, BrightBlack, BrightWhite are unset there and take VS Code's default dark values |
| Ghostty | [doctly/switchboard](https://github.com/doctly/switchboard) `public/terminal-themes.js`, the former Terminal Theme of this name; the interface and syntax colours are derived from it | `e594fa9` | MIT | the same file |

No ANSI palette was derived: every one is published, except the four colours of
SynthWave '84 noted in the table.

## MIT License

The works under the MIT License and their copyright notices:

- [Visual Studio Code (the built-in themes and the default terminal palette)](https://github.com/microsoft/vscode): Copyright (c) 2015 - present Microsoft Corporation
- [Colorsublime-Themes (Abyss, Kimbie Dark, Monokai, Monokai Dimmed, Quiet Light, Red, Solarized, Tomorrow Night Blue)](https://github.com/Colorsublime/Colorsublime-Themes): Copyright (c) 2015 Colorsublime.com
- [Switchboard (the Ghostty colours)](https://github.com/doctly/switchboard): Copyright (c) 2025 Doctly
- [Solarized](https://github.com/altercation/solarized): Copyright (c) 2011 Ethan Schoonover
- [Tomorrow Theme](https://github.com/chriskempson/tomorrow-theme): Copyright (C) 2011 Chris Kempson
- [One Dark Pro](https://github.com/Binaryify/OneDark-Pro): Copyright (c) 2013-2022 Binaryify
- [Dracula](https://github.com/dracula/visual-studio-code): Copyright (c) 2016 Dracula Theme
- [GitHub Theme](https://github.com/primer/github-vscode-theme): Copyright (c) 2020 Primer
- [Catppuccin for VS Code](https://github.com/catppuccin/vscode): Copyright (c) 2021 Catppuccin
- [Catppuccin palette](https://github.com/catppuccin/palette): Copyright (c) 2021 Catppuccin
- [Tokyo Night](https://github.com/tokyo-night/tokyo-night-vscode-theme): Copyright (c) 2018-present Enkia
- [Nord](https://github.com/nordtheme/visual-studio-code): Copyright (c) 2016-present Sven Greb <development@svengreb.de> (https://www.svengreb.de)
- [Gruvbox Theme](https://github.com/jdinhify/vscode-theme-gruvbox): Copyright © 2017 JD
- [Night Owl and Light Owl](https://github.com/sdras/night-owl-vscode-theme): Copyright (c) 2018 Sarah Drasner
- [Ayu for VS Code](https://github.com/ayu-theme/vscode-ayu): Copyright (c) 2016 Ike Ku
- [Ayu colors](https://github.com/ayu-theme/ayu-colors): Copyright (c) Konstantin Pschera <me@kons.ch> (kons.ch)
- [Rosé Pine](https://github.com/rose-pine/vscode): Copyright (c) 2021 Rosé Pine
- [SynthWave '84](https://github.com/robb0wen/synthwave-vscode): Copyright (c) 2019 Robb Owen

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
