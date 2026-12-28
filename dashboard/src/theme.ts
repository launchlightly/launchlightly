import { Button, createTheme, NavLink } from '@mantine/core';

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 6, dark: 5 },
  colors: {
    brand: ['#f2eeff', '#e2daff', '#c4b4fd', '#a489fb', '#8a66f9', '#784ef8', '#6a3df8', '#5a30dc', '#4f29c4', '#4221aa'],
    dark: ['#dbd8ea', '#bcb8d0', '#938eab', '#6a6585', '#3a3556', '#2c2845', '#1c1930', '#141226', '#100e1f', '#0b0a17'],
  },
  defaultRadius: 'md',
  cursorType: 'pointer',
  respectReducedMotion: true,
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  headings: { sizes: { h1: { fontSize: '1.6rem' }, h2: { fontSize: '1.15rem' }, h3: { fontSize: '0.95rem' } } },
  components: {
    Button: Button.extend({ classNames: { root: 'press' } }),
    NavLink: NavLink.extend({ classNames: { root: 'nav-link' } }),
  },
});
