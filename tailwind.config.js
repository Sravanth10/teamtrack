/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        review: {
          surface: 'rgb(var(--color-review-bg) / var(--color-review-bg-opacity))',
          text: 'rgb(var(--color-review-text) / <alpha-value>)',
        },
        brand: {
          50: '#f5f7ff',
          100: '#ebf0ff',
          200: '#d6e0ff',
          300: '#b3c7ff',
          400: '#85a3ff',
          500: '#5275ff', // Primary Brand Color
          600: '#2e4cff',
          700: '#1b32ff',
          800: '#0014e3',
          900: '#000cad',
        },
        dark: {
          50: '#f8fafc',
          100: '#f1f5f9',
          200: '#e2e8f0',
          300: '#cbd5e1',
          400: '#94a3b8',
          500: '#64748b',
          600: '#475569',
          700: 'rgb(var(--color-border-focus) / <alpha-value>)',
          800: 'rgb(var(--color-border) / <alpha-value>)',
          900: 'rgb(var(--color-card) / <alpha-value>)',
          950: 'rgb(var(--color-bg) / <alpha-value>)',
        },
        slate: {
          50: '#f8fafc',
          100: 'rgb(var(--color-text-primary) / <alpha-value>)',
          200: 'rgb(var(--color-text-secondary) / <alpha-value>)',
          300: 'rgb(var(--color-text-muted) / <alpha-value>)',
          400: 'rgb(var(--color-text-muted-more) / <alpha-value>)',
          500: 'rgb(var(--color-text-placeholder) / <alpha-value>)',
          600: '#475569',
          700: '#334155',
          800: '#1e293b',
          900: '#0f172a',
          950: '#020617',
        },
        white: 'rgb(var(--color-white) / <alpha-value>)',
      },
      fontFamily: {
        sans: ['Outfit', 'Inter', 'sans-serif'],
      },
      boxShadow: {
        'glass': '0 8px 32px 0 rgba(31, 38, 135, 0.07)',
        'glass-hover': '0 8px 32px 0 rgba(82, 117, 255, 0.15)',
        'glow-brand': '0 0 15px rgba(82, 117, 255, 0.35)',
      }
    },
  },
  plugins: [],
}
