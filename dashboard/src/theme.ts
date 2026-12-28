import { Button, createTheme, NavLink } from '@mantine/core';

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 6, dark: 5 },
  colors: {
    brand: ['#ecf2ff', '#d9e3fc', '#b0c4f7', '#84a3f3', '#5f86ef', '#4874ed', '#3b6bed', '#2d5ad3', '#2450be', '#1544a8'],
    dark: ['#d3d8e6', '#b4bacb', '#8b93a8', '#636b82', '#333b52', '#272e42', '#181d2b', '#121622', '#0e1118', '#090b11'],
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
