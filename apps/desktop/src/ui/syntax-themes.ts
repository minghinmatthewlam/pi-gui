import bash from "@shikijs/langs/bash";
import javascript from "@shikijs/langs/javascript";
import json from "@shikijs/langs/json";
import python from "@shikijs/langs/python";
import tsx from "@shikijs/langs/tsx";
import typescript from "@shikijs/langs/typescript";
import catppuccinLatte from "@shikijs/themes/catppuccin-latte";
import catppuccinMocha from "@shikijs/themes/catppuccin-mocha";
import darkPlus from "@shikijs/themes/dark-plus";
import dracula from "@shikijs/themes/dracula";
import githubDarkDefault from "@shikijs/themes/github-dark-default";
import githubLightDefault from "@shikijs/themes/github-light-default";
import gruvboxDarkMedium from "@shikijs/themes/gruvbox-dark-medium";
import gruvboxLightMedium from "@shikijs/themes/gruvbox-light-medium";
import lightPlus from "@shikijs/themes/light-plus";
import nord from "@shikijs/themes/nord";
import tokyoNight from "@shikijs/themes/tokyo-night";
import type { ThemeRegistration } from "shiki/core";
import type { SyntaxThemeId } from "../../contracts/theme";
import draculaLight from "./syntax-themes/dracula-light.json";
import nordLight from "./syntax-themes/nord-light.json";
import tokyoNightLight from "./syntax-themes/tokyo-night-light.json";

/*
 * Code colours come from the active preset's VS Code theme file, the same file
 * its seed was taken from. Themes without a shiki bundle (Tokyo Night light,
 * Nord light, Dracula's Alucard) are shipped in ./syntax-themes.
 *
 * Kept in its own module so the main renderer startup bundle does not carry
 * grammar and theme data; only the lazy syntax-highlight engine and the lazy
 * terminal panel import it.
 */
export const syntaxThemes: Readonly<Record<SyntaxThemeId, ThemeRegistration>> = {
  "github-light-default": githubLightDefault,
  "github-dark-default": githubDarkDefault,
  "catppuccin-latte": catppuccinLatte,
  "catppuccin-mocha": catppuccinMocha,
  "tokyo-night-light": tokyoNightLight as ThemeRegistration,
  "tokyo-night": tokyoNight,
  "nord-light": nordLight as ThemeRegistration,
  nord,
  "dracula-light": draculaLight as ThemeRegistration,
  dracula,
  "gruvbox-light-medium": gruvboxLightMedium,
  "gruvbox-dark-medium": gruvboxDarkMedium,
  "light-plus": lightPlus,
  "dark-plus": darkPlus,
};

export const syntaxLanguages = [typescript, tsx, javascript, json, python, bash];
