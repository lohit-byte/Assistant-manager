/**
 * Seasonal skin switch — the ONE flag that turns the Winter Night theme on or off.
 *
 * When SEASON is 'winter':
 *   - app/layout.tsx stamps <html data-season="winter">, which activates every
 *     [data-season='winter'] token/component override in app/globals.css.
 *   - the fixed snow layer and the ambient gold glow are mounted once in the root layout.
 *   - the Settings > Appearance page shows the Snow switch.
 *
 * Set SEASON to 'none' to return to the original black-and-orange Swiss palette
 * after the holidays. No component imports this value, so nothing else changes.
 */
export type Season = 'winter' | 'none'

export const SEASON: Season = 'winter'

export const IS_WINTER = SEASON === 'winter'

/**
 * Light-theme skin switch. 'frost' is the sky-and-teal light theme; set this to
 * 'previous' to keep the seasonal dark theme but restore the old off-white light
 * palette (the previous light theme) after the holidays.
 */
export type LightSkin = 'frost' | 'previous'
export const LIGHT_SKIN: LightSkin = 'frost'

/** Browser chrome colour, kept in sync with app/layout.tsx + lib/theme.tsx. */
export const SEASON_COLORS = {
  dark: IS_WINTER ? '#0b0806' : '#000000',
  light: IS_WINTER ? (LIGHT_SKIN === 'frost' ? '#eaf5f3' : '#f6f8fb') : '#fafafa',
} as const
