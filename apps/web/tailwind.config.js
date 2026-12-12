/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        sand: {
          50: '#FFFFFF',
          100: '#F5F7FB',
          200: '#E8EDF5',
          300: '#D5DDEA',
          400: '#9AA9BF',
        },
        ink: {
          DEFAULT: '#172033',
          700: '#25324A',
          500: '#43516A',
          400: '#52637A',
          300: '#607088',
        },
        // Preserve existing utility names; the brand palette is now blue.
        pine: {
          DEFAULT: '#1D4ED8',
          700: '#1E40AF',
          600: '#1D4ED8',
          500: '#2563EB',
          100: '#DBEAFE',
          50: '#EFF6FF',
        },
        coral: {
          DEFAULT: '#C94B42',
          600: '#AD3934',
          500: '#C94B42',
          100: '#FFF0EE',
        },
        canvas: '#111827',
        teal: '#7C3AED',
      },
      fontFamily: {
        sans: [
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          '"Noto Sans CJK SC"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: ['"JetBrains Mono"', '"SFMono-Regular"', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(23,32,51,0.06), 0 8px 24px rgba(23,32,51,0.06)',
        panel: '0 12px 40px rgba(23,32,51,0.12)',
      },
      borderRadius: {
        xl: '14px',
        '2xl': '20px',
      },
    },
  },
  plugins: [],
}
